package usecase

import (
	"context"
	"errors"
	"slices"
	"time"

	"srez/internal/entities"
)

var ErrResourceHidden = errors.New("resource not found")
var ErrForbidden = errors.New("operation forbidden")
var ErrConflict = errors.New("resource conflict")

type BrandPatch struct {
	Name, Slug, Description, LogoURL, BannerURL *string
	Contacts                                    *entities.BrandContacts
	Appearance                                  *entities.BrandAppearance
}
type ProductPatch struct {
	Name, Description *string
	PriceKopecks      *int64
	Category          *entities.ProductCategory
	Materials         *[]string
}
type ManagedBrand struct {
	Brand  entities.Brand
	Role   entities.BrandRole
	Grants []string
}
type ManagementTx interface {
	DropTx
	ListInventoryGroups(context.Context, InventoryGroupQuery) ([]InventoryGroup, error)
	ListInventoryVariants(context.Context, InventoryQuery) ([]InventoryVariant, error)
	ReadInventoryVariant(context.Context, int64) (InventoryVariant, error)
	ListInventoryMovements(context.Context, int64, int64, int) ([]InventoryMovement, error)
	ListBrandOrders(context.Context, BrandOrderQuery) ([]BrandOrder, error)
	ReadBrandOrder(context.Context, int64, int64) (BrandOrder, []BrandOrderItem, error)
	ProductVariantTx
	BrandPage(context.Context) (*entities.BrandPageEditorState, error)
	SaveBrandPage(context.Context, entities.BrandPageEditorState) error
	BrandEditorialMedia(context.Context) ([]int64, error)
	BindBrandEditorialMedia(context.Context, int64) error
	BindBrandVideo(context.Context, int64) error
	Membership(context.Context, int64) (*entities.BrandMembership, error)
	SaveMembership(context.Context, entities.BrandMembership) error
	ReplaceGrants(context.Context, int64, entities.BrandMembership, []string) error
	FindUser(context.Context, string) (int64, error)
	Members(context.Context) ([]entities.BrandMembership, error)
	SaveBrand(context.Context, entities.Brand) error
	Products(context.Context) ([]entities.Product, error)
	Product(context.Context, int64) (*entities.Product, error)
	Publication(context.Context, int64) (entities.ProductPublication, error)
	SaveProduct(context.Context, entities.Product) error
	InsertProduct(context.Context, entities.Product) (*entities.Product, error)
}
type ManagementRepository interface {
	HasActiveBrandMembership(context.Context, int64, int64) (bool, error)
	CreateBrand(context.Context, int64, entities.Brand) (*entities.Brand, error)
	MyBrands(context.Context, int64, bool) ([]ManagedBrand, error)
	// WithinBrand locks the brand before memberships/products and keeps the lock
	// through callback commit. Every management writer uses this same boundary.
	WithinBrand(context.Context, int64, func(ManagementTx, *entities.Brand) error) error
	ProductBrand(context.Context, int64) (int64, error)
}
type Management struct {
	repo                    ManagementRepository
	brandPageWriteVersion   int
	videoWrites             bool
	lookWrites              bool
	collectionWritesEnabled bool
	customSectionWrites     bool
	inventoryQA             bool
}

func NewManagement(repo ManagementRepository) *Management {
	return &Management{repo: repo, brandPageWriteVersion: entities.BrandPageCompositionVersion}
}
func (m *Management) CreateBrand(ctx context.Context, uid int64, name, slug string) (*entities.Brand, error) {
	if uid <= 0 {
		return nil, ErrForbidden
	}
	b, e := entities.NewBrand(name, slug, time.Now().UTC())
	if e != nil {
		return nil, e
	}
	return m.repo.CreateBrand(ctx, uid, *b)
}
func (m *Management) MyBrands(ctx context.Context, uid int64, invitations bool) ([]ManagedBrand, error) {
	if uid <= 0 {
		return nil, ErrForbidden
	}
	return m.repo.MyBrands(ctx, uid, invitations)
}
func authorize(ctx context.Context, tx ManagementTx, uid int64, permission BrandPermission) error {
	if uid <= 0 {
		return ErrForbidden
	}
	member, e := tx.Membership(ctx, uid)
	if e != nil {
		return e
	}
	if member == nil || member.Status() != entities.MembershipActive {
		return ErrResourceHidden
	}
	if member.Role() != entities.BrandOwner && member.Role() != entities.BrandEditor {
		return ErrResourceHidden
	}
	if permission != "" && !slices.Contains(BrandPermissions(member.Role(), member.Grants()), permission) {
		return ErrForbidden
	}
	return nil
}
func (m *Management) brand(ctx context.Context, uid, id int64, permission BrandPermission, fn func(ManagementTx, *entities.Brand) error) error {
	if uid <= 0 {
		return ErrForbidden
	}
	member, err := m.repo.HasActiveBrandMembership(ctx, uid, id)
	if err != nil {
		return err
	}
	if !member {
		return ErrResourceHidden
	}
	// The preflight takes no row locks. Recheck under brand -> membership.
	return m.repo.WithinBrand(ctx, id, func(tx ManagementTx, b *entities.Brand) error {
		if e := authorize(ctx, tx, uid, permission); e != nil {
			return e
		}
		return fn(tx, b)
	})
}
func (m *Management) GetBrand(ctx context.Context, uid, id int64) (*entities.Brand, error) {
	var result *entities.Brand
	e := m.brand(ctx, uid, id, "", func(_ ManagementTx, b *entities.Brand) error { result = b; return nil })
	return result, e
}
func (m *Management) ChangeBrand(ctx context.Context, uid, id int64, p BrandPatch, action string) (*entities.Brand, error) {
	var result *entities.Brand
	e := m.brand(ctx, uid, id, brandEdit, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		now := nondecreasingTime(time.Now().UTC(), b.UpdatedAt())
		var e error
		switch action {
		case "publish":
			e = b.Publish(now)
		case "unpublish":
			e = b.Unpublish(now)
		case "patch":
			e = applyBrandPatch(b, p, now)
		default:
			return entities.ErrInvalidValue
		}
		if e != nil {
			return e
		}
		if e = tx.SaveBrand(ctx, *b); e != nil {
			return e
		}
		result = b
		return nil
	})
	return result, e
}

func applyBrandPatch(b *entities.Brand, p BrandPatch, now time.Time) error {
	count := 0
	for _, v := range []struct {
		value  *string
		change func(string, time.Time) error
	}{{p.Name, b.ChangeName}, {p.Slug, b.ChangeSlug}, {p.Description, b.ChangeDescription}, {p.LogoURL, b.ChangeLogo}, {p.BannerURL, b.ChangeBanner}} {
		if v.value == nil {
			continue
		}
		count++
		if err := v.change(*v.value, now); err != nil {
			return err
		}
	}
	if p.Contacts != nil {
		count++
		if err := b.ChangeContacts(*p.Contacts, now); err != nil {
			return err
		}
	}
	if p.Appearance != nil {
		count++
		if err := b.ChangeAppearance(*p.Appearance, now); err != nil {
			return err
		}
	}
	if count == 0 {
		return entities.ErrInvalidValue
	}
	return nil
}
func (m *Management) Members(ctx context.Context, uid, id int64) ([]entities.BrandMembership, error) {
	var result []entities.BrandMembership
	e := m.brand(ctx, uid, id, teamManage, func(tx ManagementTx, _ *entities.Brand) error { var e error; result, e = tx.Members(ctx); return e })
	return result, e
}
func (m *Management) Invite(ctx context.Context, uid, id int64, username string, grants ...string) (*entities.BrandMembership, error) {
	if grants == nil {
		grants = []string{"editor"}
	}
	ordered, err := validateStaffGrants(grants)
	if err != nil {
		return nil, err
	}
	var result *entities.BrandMembership
	e := m.brand(ctx, uid, id, teamManage, func(tx ManagementTx, b *entities.Brand) error {
		target, e := tx.FindUser(ctx, username)
		if e != nil {
			return e
		}
		if target == 0 {
			return ErrResourceHidden
		}
		if target == uid {
			return ErrConflict
		}
		member, e := tx.Membership(ctx, target)
		if e != nil {
			return e
		}
		now := time.Now().UTC()
		if member == nil {
			member, e = entities.NewEditorInvitation(target, b.ID(), uid, now)
		} else {
			now = nondecreasingTime(now, member.UpdatedAt())
			e = member.Reinvite(uid, now)
		}
		if e != nil {
			return e
		}
		if e = tx.SaveMembership(ctx, *member); e != nil {
			return e
		}
		if e = tx.ReplaceGrants(ctx, uid, *member, ordered); e != nil {
			return e
		}
		result, e = tx.Membership(ctx, target)
		return e
	})
	return result, e
}
func (m *Management) Invitation(ctx context.Context, uid, id int64, accept bool) (*entities.BrandMembership, error) {
	var result *entities.BrandMembership
	e := m.repo.WithinBrand(ctx, id, func(tx ManagementTx, _ *entities.Brand) error {
		if uid <= 0 {
			return ErrForbidden
		}
		member, e := tx.Membership(ctx, uid)
		if e != nil {
			return e
		}
		if member == nil {
			return ErrResourceHidden
		}
		if accept {
			e = member.Accept(nondecreasingTime(time.Now().UTC(), member.UpdatedAt()))
		} else {
			e = member.Decline(nondecreasingTime(time.Now().UTC(), member.UpdatedAt()))
		}
		if e != nil {
			return e
		}
		if e = tx.SaveMembership(ctx, *member); e != nil {
			return e
		}
		result = member
		return nil
	})
	return result, e
}
func (m *Management) Revoke(ctx context.Context, uid, id, target int64) error {
	return m.brand(ctx, uid, id, teamManage, func(tx ManagementTx, _ *entities.Brand) error {
		member, e := tx.Membership(ctx, target)
		if e != nil {
			return e
		}
		if member == nil {
			return ErrResourceHidden
		}
		if member.Role() == entities.BrandOwner {
			return ErrForbidden
		}
		if e = member.Revoke(nondecreasingTime(time.Now().UTC(), member.UpdatedAt())); e != nil {
			return e
		}
		if e = tx.SaveMembership(ctx, *member); e != nil {
			return e
		}
		return tx.ReplaceGrants(ctx, uid, *member, []string{})
	})
}
func (m *Management) CreateProduct(ctx context.Context, uid int64, p entities.Product) (*entities.Product, error) {
	var result *entities.Product
	e := m.brand(ctx, uid, p.BrandID(), productsManage, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		if p.ID() != 0 || p.Status() != entities.ProductDraft {
			return entities.ErrInvalidValue
		}
		var e error
		result, e = tx.InsertProduct(ctx, p)
		return e
	})
	return result, e
}
func (m *Management) Products(ctx context.Context, uid, id int64) ([]entities.Product, error) {
	var result []entities.Product
	e := m.brand(ctx, uid, id, productsManage, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		var e error
		result, e = tx.Products(ctx)
		return e
	})
	return result, e
}
func (m *Management) ChangeProduct(ctx context.Context, uid, id int64, p ProductPatch, action string) (*entities.Product, error) {
	brandID, e := m.repo.ProductBrand(ctx, id)
	if e != nil {
		return nil, e
	}
	var result *entities.Product
	e = m.brand(ctx, uid, brandID, productsManage, func(tx ManagementTx, b *entities.Brand) error {
		if b.Status() == entities.BrandSuspended {
			return ErrForbidden
		}
		product, e := tx.Product(ctx, id)
		if e != nil {
			return e
		}
		if product == nil || product.BrandID() != b.ID() {
			return ErrResourceHidden
		}
		now := nondecreasingTime(time.Now().UTC(), product.UpdatedAt())
		switch action {
		case "publish":
			if b.Status() != entities.BrandActive {
				return ErrConflict
			}
			data, e := tx.Publication(ctx, id)
			if e != nil {
				return e
			}
			if e = product.Publish(data, now); e != nil {
				return e
			}
		case "hide":
			e = product.Hide(now)
		case "unpublish":
			e = product.Unpublish(now)
		case "patch":
			e = applyProductPatch(product, p, now)
		default:
			return entities.ErrInvalidValue
		}
		if e != nil {
			return e
		}
		if e = tx.SaveProduct(ctx, *product); e != nil {
			return e
		}
		result = product
		return nil
	})
	return result, e
}

func applyProductPatch(product *entities.Product, p ProductPatch, now time.Time) error {
	count := 0
	for _, v := range []struct {
		value  *string
		change func(string, time.Time) error
	}{{p.Name, product.ChangeName}, {p.Description, product.ChangeDescription}} {
		if v.value == nil {
			continue
		}
		count++
		if err := v.change(*v.value, now); err != nil {
			return err
		}
	}
	if p.PriceKopecks != nil {
		count++
		if err := product.ChangePrice(*p.PriceKopecks, now); err != nil {
			return err
		}
	}
	if p.Category != nil {
		count++
		if err := product.ChangeCategory(*p.Category, now); err != nil {
			return err
		}
	}
	if p.Materials != nil {
		count++
		if err := product.ChangeMaterials(*p.Materials, now); err != nil {
			return err
		}
	}
	if count == 0 {
		return entities.ErrInvalidValue
	}
	return nil
}
