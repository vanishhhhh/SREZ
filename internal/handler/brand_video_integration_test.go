package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"testing"

	"srez/internal/entities"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func TestPostgresPrivateBrandVideo(t *testing.T) {
	ctx := context.Background()
	adapter, _ := auditAdapter(t)
	h, db := newPVMHTTP(t)
	objects := &mediaS3Recorder{S3: adapter}
	repo := postgresql.NewMedia(db)
	disabled := usecase.NewMedia(repo, objects, "srez-media", h.management)
	h.SetMedia(disabled)
	owner, ownerID := pvmAccount(t, h, "video_owner")
	editor, editorID := pvmAccount(t, h, "video_editor")
	other, otherID := pvmAccount(t, h, "video_other")
	guest := pvmHTTPClient{t: t, h: h}
	brand := pvmDecode[brandResponse](t, owner.call("POST", "/brands", `{"name":"Video Studio","slug":"video-studio"}`, 201))
	foreign := pvmDecode[brandResponse](t, other.call("POST", "/brands", `{"name":"Other Studio","slug":"other-studio"}`, 201))
	path := fmt.Sprintf("/brands/%d", brand.ID)
	owner.call("POST", path+"/invitations", `{"username":"video_editor"}`, 201)
	editor.call("POST", path+"/invitations/accept", "{}", 200)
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
	oversize := req
	oversize.SizeBytes = usecase.MaxMediaBytes + 1
	metadata, _ := json.Marshal(oversize)
	owner.call("POST", "/media/uploads", string(metadata), 413)
	metadata, _ = json.Marshal(req)
	owner.call("POST", "/media/uploads", string(metadata), 403)
	media := usecase.NewMedia(repo, objects, "srez-media", h.management)
	media.EnableBrandVideoWrites()
	h.SetMedia(media)
	other.call("POST", "/media/uploads", string(metadata), 404)
	guest.call("POST", "/media/uploads", string(metadata), 401)
	start, err := media.Create(ctx, editorID, req)
	if err != nil {
		t.Fatal(err)
	}
	upload := func(uid, id int64, data []byte) error {
		_, err := media.Upload(ctx, uid, id, req.ContentType, int64(len(data)), bytes.NewReader(data))
		return err
	}
	// Simulate a restart with writes disabled after the editor reserved the upload.
	writes := objects.puts.Load()
	body := bytes.NewReader(clip)
	if _, err = disabled.Upload(ctx, editorID, start.ID, req.ContentType, req.SizeBytes, body); !errors.Is(err, usecase.ErrForbidden) {
		t.Fatal("disabled video completion", err)
	}
	if objects.puts.Load() != writes || body.Len() != len(clip) {
		t.Fatal("disabled upload consumed bytes or wrote to storage")
	}
	pending, err := repo.Upload(ctx, editorID, start.ID)
	if err != nil || pending.State != "pending" {
		t.Fatal("disabled upload claimed reservation", err)
	}

	if err = upload(otherID, start.ID, clip); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("foreign upload", err)
	}
	if err = upload(editorID, start.ID, clip[:10]); !errors.Is(err, entities.ErrInvalidValue) {
		t.Fatal(err)
	}
	if err = upload(editorID, start.ID, make([]byte, len(clip))); !errors.Is(err, usecase.ErrVideoFormat) || objects.puts.Load() != writes {
		t.Fatal("invalid upload", err)
	}
	ready := auditUpload(t, editor, req, clip)
	h.SetMedia(disabled) // Existing private reads must survive rollback.
	id := ready.AssetID
	content := fmt.Sprintf("/media/assets/%d/content", id)
	for _, user := range []pvmHTTPClient{owner, editor} {
		w := user.call("GET", content, "", 200)
		if w.Header().Get("Content-Type") != req.ContentType || w.Header().Get("Cache-Control") != "no-store" || !bytes.Equal(w.Body.Bytes(), clip) {
			t.Fatal("incorrect private delivery")
		}
	}
	owner.call("GET", content+"?width=480", "", 400)
	guest.call("GET", content, "", 404)
	other.call("GET", content, "", 404)
	if _, err = db.Exec("UPDATE brand_campaign_videos SET brand_id=$1 WHERE asset_id=$2", foreign.ID, id); err == nil {
		t.Fatal("cross-brand binding accepted")
	}
	start, err = media.Create(ctx, editorID, req)
	if err != nil {
		t.Fatal(err)
	}
	objects.afterPut = func() {
		if err := h.management.Revoke(ctx, ownerID, brand.ID, editorID); err != nil {
			t.Fatal(err)
		}
	}
	if err = upload(editorID, start.ID, clip); !errors.Is(err, usecase.ErrResourceHidden) {
		t.Fatal("revoked during PUT", err)
	}
	editor.call("GET", content, "", 404)
	owner.call("GET", content, "", 200)
	if _, err = db.Exec("UPDATE brand_campaign_videos SET retain_until=now()-interval '1 minute' WHERE asset_id=$1", id); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.Garbage(ctx); err != nil {
		t.Fatal(err)
	}
	owner.call("GET", content, "", 404)
}
