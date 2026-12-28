package postgresql

import (
	"context"
	"encoding/json"
	"log"
	"sync/atomic"
	"time"

	"github.com/jmoiron/sqlx"
	"srez/internal/usecase"
)

type discoveryAction struct {
	kind          string
	user, product int64
	at            time.Time
}

// Discovery uses one bounded post-commit writer. No analytics query runs
// inside a shopping transaction or waits on the buyer's request.
type Discovery struct {
	db          *sqlx.DB
	environment string
	actions     chan discoveryAction
	dropped     atomic.Uint64
}

func NewDiscovery(db *sqlx.DB, nonLive bool) *Discovery {
	env := "unclassified"
	if nonLive {
		env = "non_live"
	}
	return &Discovery{db: db, environment: env, actions: make(chan discoveryAction, 1024)}
}

func (d *Discovery) InsertTelemetry(ctx context.Context, user int64, guest string, events []usecase.DiscoveryEvent) error {
	body, err := json.Marshal(events)
	if err != nil {
		return err
	}
	// A missing/private product is silently ignored. Never reveal which
	// identifiers matched. All uniqueness constraints are handled atomically.
	_, err = d.db.ExecContext(ctx, `
 INSERT INTO discovery_events (event_id,event_type,schema_version,occurred_at,product_id,user_id,guest_id,request_id,source,position,sort_mode,ranking_profile,trust,environment)
 SELECT e.event_id::uuid,e.event_type,e.schema_version,to_timestamp(e.occurred_at_ms/1000.0),p.id,
 NULLIF($2::bigint,0),NULLIF($3::text,'')::uuid,e.request_id::uuid,e.source,NULLIF(e.position,0),NULLIF(e.sort,''),
 CASE WHEN e.sort='recommended' THEN 'v1-e60' END,'client',$4
 FROM jsonb_to_recordset($1::jsonb) AS e(event_id text,event_type text,schema_version int,occurred_at_ms bigint,product_id bigint,request_id text,source text,position int,sort text)
 JOIN products p ON p.id=e.product_id AND p.status='published'
 JOIN brands b ON b.id=p.brand_id AND b.status='active'
 ORDER BY e.event_id ON CONFLICT DO NOTHING`, string(body), user, guest, d.environment)
	return err
}

func (d *Discovery) enqueue(a discoveryAction) {
	if d == nil || a.product <= 0 {
		return
	}
	a.at = time.Now()
	select {
	case d.actions <- a:
	default:
		d.dropped.Add(1)
	}
}

func (d *Discovery) write(ctx context.Context, a discoveryAction) error {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	_, err := d.db.ExecContext(ctx, `INSERT INTO discovery_events(event_type,occurred_at,product_id,user_id,source,trust,environment)
 VALUES($1,$2,$3,$4,'shopping','server',$5)`, a.kind, a.at, a.product, a.user, d.environment)
	return err
}

func (d *Discovery) Prune(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	_, err := d.db.ExecContext(ctx, `DELETE FROM discovery_events WHERE ctid IN
 (SELECT ctid FROM discovery_events WHERE server_received_at < now()-interval '90 days'
 ORDER BY server_received_at LIMIT 2000 FOR UPDATE SKIP LOCKED)`)
	return err
}

func (d *Discovery) reportDrops() {
	if n := d.dropped.Swap(0); n > 0 {
		log.Printf("discovery_actions_dropped=%d", n)
	}
}

// Run is stopped after the HTTP producers have shut down. Finish a write
// already in progress, then give the remaining queue one shared deadline.
func (d *Discovery) Run(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	defer d.reportDrops()
	writes := context.WithoutCancel(ctx)
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
		case a := <-d.actions:
			if err := d.write(writes, a); err != nil {
				d.dropped.Add(1)
			}
		case <-ticker.C:
			d.reportDrops()
			if err := d.Prune(ctx); err != nil && ctx.Err() == nil {
				log.Print("discovery_retention_failed")
			}
		}
	}
	drain, cancel := context.WithTimeout(writes, 2*time.Second)
	defer cancel()
	for remaining := len(d.actions); remaining > 0; remaining-- {
		if drain.Err() != nil {
			d.dropped.Add(uint64(remaining))
			return
		}
		if err := d.write(drain, <-d.actions); err != nil {
			d.dropped.Add(1)
		}
	}
}
