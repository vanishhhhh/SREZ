package postgresql

import (
	"context"

	"github.com/lib/pq"
	"srez/internal/entities"
)

// The caller holds the brand lock. Lock requested assets in ID order, then
// check their staging bindings in a fresh snapshot after any wait on GC.
func (m *managementTx) replacePageVideos(ctx context.Context, state entities.BrandPageEditorState) error {
	var refs [2]*int64
	clips := []int64{}
	for i, page := range []*entities.BrandPageConfig{&state.Draft, state.Published} {
		if page == nil {
			continue
		}
		for _, block := range page.Blocks {
			if block.Video != nil && block.Video.Clip != nil {
				refs[i] = block.Video.Clip
				clips = append(clips, *block.Video.Clip)
			}
		}
	}
	if len(clips) > 0 {
		if _, err := m.tx.ExecContext(ctx, `SELECT id FROM media_assets WHERE id=ANY($1) AND brand_id=$2
     AND purpose='brand_campaign_video' AND state='ready' ORDER BY id FOR UPDATE`, pq.Array(clips), m.brandID); err != nil {
			return err
		}
	}
	if _, err := m.tx.ExecContext(ctx, `UPDATE brand_campaign_videos SET retain_until=now()+interval '7 days'
 WHERE brand_id=$1 AND asset_id IN (SELECT asset_id FROM brand_page_videos WHERE brand_id=$1)
 AND NOT (asset_id=ANY($2))`, m.brandID, pq.Array(clips)); err != nil {
		return err
	}
	if _, err := m.tx.ExecContext(ctx, "DELETE FROM brand_page_videos WHERE brand_id=$1", m.brandID); err != nil {
		return err
	}
	for i, id := range refs {
		if id == nil {
			continue
		}
		result, err := m.tx.ExecContext(ctx, `INSERT INTO brand_page_videos(brand_id,published,asset_id)
    SELECT v.brand_id,$2,v.asset_id FROM brand_campaign_videos v JOIN media_assets a ON a.id=v.asset_id
    WHERE v.brand_id=$1 AND a.brand_id=$1 AND v.asset_id=$3 AND a.state='ready' AND a.purpose='brand_campaign_video'`, m.brandID, i == 1, *id)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return entities.ErrInvalidValue
		}
	}
	return nil
}
