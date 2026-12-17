package handler

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"testing"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresPrivateBrandVideoSnapshots(t *testing.T) {
	ctx := context.Background()
	adapter, _ := auditAdapter(t)
	h, db := newPVMHTTP(t)
	repo := postgresql.NewMedia(db)
	media := usecase.NewMedia(repo, adapter, "srez-media", h.management)
	media.EnableBrandVideoWrites()
	h.SetMedia(media)
	owner, ownerID := pvmAccount(t, h, "video_owner")
	other, _ := pvmAccount(t, h, "video_other")
	guest := pvmHTTPClient{t: t, h: h}
	brand := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Video Studio","slug":"video-studio"}`, 201))
	foreign := pvmDecode[brandResponse](t, other.call("POST", "/brands", `{"name":"Other Studio","slug":"other-studio"}`, 201))
	path := fmt.Sprintf("/brands/%d", brand.ID)
	jpeg, _, _ := mediaTestSources(t)
	logo := auditUpload(t, owner, usecase.MediaRequest{Purpose: "brand_logo", BrandID: brand.ID, ContentType: "image/jpeg", SizeBytes: int64(len(jpeg))}, jpeg)
	owner.call("PATCH", path, `{"description":"Active public brand"}`, 200)
	owner.call("POST", path+"/publish", "{}", 200)
	guest.call("GET", fmt.Sprintf("/media/assets/%d/content", logo.AssetID), "", 200)
	clip, err := os.ReadFile("../usecase/testdata/clip.webm")
	if err != nil {
		t.Fatal(err)
	}
	req := usecase.MediaRequest{Purpose: usecase.BrandVideoPurpose, BrandID: brand.ID, ContentType: "video/webm", SizeBytes: int64(len(clip))}
	a := auditUpload(t, owner, req, clip).AssetID
	b := auditUpload(t, owner, req, clip).AssetID
	req.BrandID = foreign.ID
	f := auditUpload(t, other, req, clip).AssetID
	image := usecase.MediaRequest{Purpose: "brand_editorial_image", BrandID: brand.ID, ContentType: "image/jpeg", SizeBytes: int64(len(jpeg))}
	cover := auditUpload(t, owner, image, jpeg).AssetID
	image.BrandID = foreign.ID
	foreignCover := auditUpload(t, other, image, jpeg).AssetID
	m := h.management
	state, err := m.EditBrandPage(ctx, ownerID, brand.ID)
	if err != nil {
		t.Fatal(err)
	}
	draft := state.Draft
	draft.SchemaVersion = 2
	video := &entities.CampaignVideo{}
	draft.Blocks = append(draft.Blocks, entities.BrandPageBlock{ID: "video", Type: entities.BrandPageVideo, Layout: "video", Content: entities.BrandPageContent{Source: "video"}, Video: video})
	save := func(want error) {
		t.Helper()
		next, e := m.SaveBrandPage(ctx, ownerID, brand.ID, state.Revision, draft)
		if !errors.Is(e, want) {
			t.Fatalf("save: %v want %v", e, want)
		}
		if e == nil {
			state = next
		}
	}
	publish := func(want error) {
		t.Helper()
		next, e := m.PublishBrandPage(ctx, ownerID, brand.ID, state.Revision)
		if !errors.Is(e, want) {
			t.Fatalf("publish: %v want %v", e, want)
		}
		if e == nil {
			state = next
		}
	}
	save(usecase.ErrBrandPageWritesLimited)
	m.EnableVideoWrites()
	save(nil)
	publish(entities.ErrInvalidValue)
	video.Clip = &a
	save(nil)
	publish(entities.ErrInvalidValue)
	video.Cover = &foreignCover
	save(entities.ErrInvalidValue)
	video.Cover = &cover
	video.Clip = &f
	save(entities.ErrInvalidValue)
	video.Clip = &cover
	save(entities.ErrInvalidValue)
	video.Clip = &a
	save(nil)
	reader := usecase.NewManagement(postgresql.NewManagement(db))
	loaded, e := reader.EditBrandPage(ctx, ownerID, brand.ID)
	if e != nil || loaded.VideoWrites || len(loaded.Draft.Blocks) != len(draft.Blocks) {
		t.Fatal("disabled reader", e)
	}
	saved := loaded.Draft.Blocks[len(draft.Blocks)-1].Video
	if saved == nil || saved.Clip == nil || *saved.Clip != a || saved.Cover == nil || *saved.Cover != cover {
		t.Fatal("disabled reader lost video or cover")
	}
	if _, e = reader.PublishBrandPage(ctx, ownerID, brand.ID, state.Revision); !errors.Is(e, usecase.ErrBrandPageWritesLimited) {
		t.Fatal(e)
	}
	expire := func() {
		t.Helper()
		if _, e := db.Exec("UPDATE brand_campaign_videos SET retain_until=now()-interval '1 minute' WHERE brand_id=$1", brand.ID); e != nil {
			t.Fatal(e)
		}
		if _, e := repo.Garbage(ctx); e != nil {
			t.Fatal(e)
		}
	}
	url := func(id int64) string { return fmt.Sprintf("/media/assets/%d/content", id) }
	checkRange := func(id int64, want int) {
		t.Helper()
		r := httptest.NewRequest("GET", url(id), nil)
		r.Header.Set("Range", "bytes=1-9")
		w := httptest.NewRecorder()
		h.router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("range %d want %d", w.Code, want)
		}
		if want == 206 && (!bytes.Equal(w.Body.Bytes(), clip[1:10]) || w.Header().Get("Content-Range") != fmt.Sprintf("bytes 1-9/%d", len(clip))) {
			t.Fatal("incorrect range")
		}
	}
	checkRange(a, 404)
	other.call("GET", url(a), "", 404)
	publish(nil)
	video.Clip = &b
	save(nil)
	expire()
	checkRange(a, 206)
	checkRange(b, 404)
	owner.call("GET", url(b), "", 200)
	owner.call("POST", path+"/unpublish", "{}", 200)
	checkRange(a, 404)
	owner.call("POST", path+"/publish", "{}", 200)
	checkRange(a, 206)
	draft.Blocks = draft.Blocks[:len(draft.Blocks)-1]
	save(nil)
	expire()
	owner.call("GET", url(b), "", 404)
	checkRange(a, 206)
	publish(nil)
	checkRange(a, 404)
	if _, e := repo.Garbage(ctx); e != nil {
		t.Fatal(e)
	}
	owner.call("GET", url(a), "", 200)
	expire()
	owner.call("GET", url(a), "", 404)
}
