package handler

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"srez/internal/config"
	"srez/internal/payments"
	"srez/internal/security"
	"srez/internal/usecase"
)

type Handler struct {
	discovery          usecase.DiscoveryStore
	drops              *usecase.Drops
	qr                 *qrHTTP
	following          usecase.Following
	router             *gin.Engine
	users              *usecase.Users
	brands             *usecase.Brands
	products           *usecase.Products
	management         *usecase.Management
	crm                *usecase.CRM
	fileImports        fileImportStore
	fileImportSlots    chan struct{}
	shopping           *usecase.Shopping
	orders             *usecase.Orders
	addressSuggestions *usecase.AddressSuggestions
	payments           *payments.Service
	refundGatewayKey   *[32]byte
	media              *usecase.Media
	wishlists          *usecase.Wishlists
	reviews            *usecase.Reviews
	searchSlots        chan struct{}
}

func NewWithUsers(users *usecase.Users) *Handler {
	return New(users, nil, nil)
}

func New(users *usecase.Users, brands *usecase.Brands, products *usecase.Products) *Handler {
	router := gin.New()
	router.Use(gin.LoggerWithFormatter(safeAccessLog), safeRecovery(gin.DefaultErrorWriter))
	_ = router.SetTrustedProxies(nil)
	h := &Handler{router: router, users: users, brands: brands, products: products, searchSlots: make(chan struct{}, 8)}
	h.publicRoutes()
	return h
}

func (h *Handler) publicRoutes() {
	h.router.GET("/projects", GetProjects)
	h.router.GET("/health", GetHealth)
	if h.brands == nil || h.products == nil {
		return
	}
	h.router.GET("/products", h.GetProducts)
	h.router.GET("/products/suggestions", h.GetProductSuggestions)
	h.router.GET("/products/:id", h.GetProduct)
	h.router.GET("/products/:id/reviews", h.reviewsReady, h.listReviews)
	h.router.GET("/brands", h.GetBrands)
	h.router.GET("/brands/:slug", h.GetBrand)
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.router.ServeHTTP(w, r)
}

func (h *Handler) HTTPServer(addr string) *http.Server {
	return &http.Server{Addr: addr, Handler: h, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 * 1024}
}

func GetProjects(c *gin.Context) {
	c.JSON(http.StatusOK, []gin.H{
		{"id": 1, "title": "Дело"},
		{"id": 2, "title": "Витрина"},
	})
}

func (h *Handler) EnableAuth(a *usecase.Auth, t *security.Tokens, cfg config.Auth) error {
	if err := h.router.SetTrustedProxies(cfg.Proxies); err != nil {
		return err
	}
	x := &authHTTP{auth: a, tokens: t, cfg: cfg, attempts: map[string]attempt{}}
	h.router.POST("/auth/register", x.source, x.limit, x.register)
	h.router.POST("/auth/login", x.source, x.limit, x.login)
	h.router.POST("/auth/verify-email", x.source, x.limit, x.verifyEmail)
	h.router.POST("/auth/resend-verification", x.source, x.limit, x.resendVerification)
	h.router.POST("/auth/forgot-password", x.source, x.limit, x.forgotPassword)
	h.router.POST("/auth/reset-password", x.source, x.limit, x.resetPassword)
	h.router.GET("/auth/csrf", x.csrfSource, x.csrf)
	h.router.POST("/auth/refresh", x.source, x.refresh)
	h.router.POST("/auth/logout", x.source, x.logout)
	h.router.GET("/profile", x.bearer, h.profile)
	h.router.GET("/profile/statistics", x.bearer, h.profileStatistics)
	h.router.PATCH("/profile", x.bearer, h.patchProfile)
	h.paymentOperatorRoutes(x)
	h.managementRoutes(x)
	h.promocodeRoutes(x)
	h.dropRoutes(x)
	h.crmRoutes(x)
	h.fileImportRoutes(x)
	h.shoppingRoutes(x)
	h.discoveryRoutes(x)
	h.qrRoutes(x)
	h.followRoutes(x)
	h.orderRoutes(x)
	h.commerceRoutes(x)
	h.router.POST("/checkout/address-suggestions", x.bearer, h.suggestAddress)
	h.reviewRoutes(x)
	h.mediaRoutes(x)
	h.wishlistRoutes(x)
	return nil
}

func (h *Handler) managementRoutes(x *authHTTP) {
	add := func(method, path string, fn gin.HandlerFunc) {
		h.router.Handle(method, path, x.bearer, h.managementReady, fn)
	}
	add("POST", "/brands", h.createBrand)
	add("GET", "/me/brands", h.myBrands)
	add("GET", "/me/brand-invitations", h.myInvitations)
	// Gin requires identical wildcard names within the GET /brands tree.
	// These private paths parse :slug as a numeric brand ID.
	add("GET", "/brands/:slug/manage", h.manageBrand)
	add("GET", "/brands/:slug/page/manage", h.getBrandPage)
	add("PUT", "/brands/:id/page/draft", h.saveBrandPage)
	add("POST", "/brands/:id/page/publish", h.publishBrandPage)
	add("GET", "/brands/:slug/members", h.members)
	add("GET", "/brands/:slug/products/manage", h.manageProducts)
	add("PATCH", "/brands/:id", h.patchBrand)
	add("POST", "/brands/:id/publish", h.publishBrand)
	add("POST", "/brands/:id/unpublish", h.unpublishBrand)
	add("POST", "/brands/:id/invitations", h.invite)
	add("POST", "/brands/:id/invitations/accept", h.acceptInvitation)
	add("POST", "/brands/:id/invitations/decline", h.declineInvitation)
	add("DELETE", "/brands/:id/members/:user_id", h.revoke)
	add("PUT", "/brands/:id/members/:user_id/grants", h.changeMemberGrants)
	add("POST", "/products", h.CreateProduct)
	add("PATCH", "/products/:id", h.patchProduct)
	add("POST", "/products/:id/publish", h.publishProduct)
	add("POST", "/products/:id/hide", h.hideProduct)
	add("POST", "/products/:id/unpublish", h.unpublishProduct)
	add("GET", "/workspace/brands/:id/dashboard", h.brandDashboard)
	add("GET", "/workspace/brands/:id/orders", h.brandOrders)
	add("GET", "/workspace/brands/:id/orders/:order_id/fulfillment", h.shipmentView)
	add("PUT", "/workspace/brands/:id/orders/:order_id/shipment", h.saveShipment)
	add("POST", "/workspace/brands/:id/orders/:order_id/fulfillment/transitions", h.shipmentTransition)
	add("POST", "/workspace/brands/:id/orders/:order_id/fulfillment/legacy-resolution", h.shipmentLegacy)
	add("GET", "/workspace/brands/:id/orders/:order_id/recipient", h.shipmentRecipient)
	add("POST", "/workspace/brands/:id/orders/:order_id/recipient-access", h.shipmentRecipient)
	add("GET", "/workspace/brands/:id/orders/:order_id", h.brandOrder)
	add("GET", "/workspace/brands/:id/inventory/groups", h.inventoryGroups)
	add("GET", "/workspace/brands/:id/inventory/groups/:color_id/sizes", h.inventoryGroups)
	add("GET", "/workspace/brands/:id/inventory/variants", h.inventoryVariants)
	add("GET", "/workspace/brands/:id/inventory/variants/:variant_id", h.inventoryVariant)
	add("GET", "/workspace/brands/:id/inventory/variants/:variant_id/movements", h.inventoryMovements)
	add("GET", "/workspace/brands/:id/inventory/variants/:variant_id/reconciliation", h.inventoryReconciliation)
	if h.management != nil && h.management.InventoryQAEnabled() {
		add("POST", "/workspace/brands/:id/inventory/variants/:variant_id/reconciliation", h.approveInventory)
		add("POST", "/workspace/brands/:id/inventory/variants/:variant_id/adjustments", h.adjustInventory)
	}
	h.variantRoutes(add)
}

func (h *Handler) variantRoutes(add func(string, string, gin.HandlerFunc)) {
	add("POST", "/products/:id/colors", h.createColor)
	add("GET", "/products/:id/colors", h.productColors)
	add("PATCH", "/products/:id/colors/:color_id", h.renameColor)
	add("DELETE", "/products/:id/colors/:color_id", h.deleteColor)
	add("POST", "/products/:id/colors/:color_id/variants", h.createVariant)
	add("GET", "/products/:id/colors/:color_id/variants", h.productVariants)
	add("PATCH", "/products/:id/colors/:color_id/variants/:variant_id", h.patchVariant)
	add("DELETE", "/products/:id/colors/:color_id/variants/:variant_id", h.deleteVariant)
	add("POST", "/products/:id/colors/:color_id/images", h.createImage)
	add("GET", "/products/:id/colors/:color_id/images", h.productImages)
	add("PATCH", "/products/:id/colors/:color_id/images/:image_id", h.patchImage)
	add("DELETE", "/products/:id/colors/:color_id/images/:image_id", h.deleteImage)
	add("POST", "/products/:id/colors/:color_id/images/reorder", h.reorderImages)
}

func (h *Handler) shoppingRoutes(x *authHTTP) {
	routes := h.router.Group("/", x.bearer, h.shoppingReady)
	routes.GET("/favorites", h.favorites)
	routes.POST("/favorites/:product_id", h.addFavorite)
	routes.DELETE("/favorites/:product_id", h.removeFavorite)
	routes.GET("/cart", h.cart)
	routes.POST("/cart/items", h.addCartItem)
	routes.PATCH("/cart/items/:id", h.setCartItem)
	routes.DELETE("/cart/items/:id", h.removeCartItem)
}

func (h *Handler) orderRoutes(x *authHTTP) {
	routes := h.router.Group("/", x.bearer, h.ordersReady)
	routes.POST("/orders", h.checkout)
	routes.GET("/orders", h.ordersList)
	routes.GET("/orders/:id", h.order)
	routes.POST("/orders/:id/cancel", h.cancelOrder)
	routes.GET("/orders/:id/payment", h.paymentView)
	routes.POST("/orders/:id/payment", func(c *gin.Context) { h.paymentMutation(c, false) })
	routes.POST("/orders/:id/payment/cancel", func(c *gin.Context) { h.paymentMutation(c, true) })
}

func (h *Handler) mediaRoutes(x *authHTTP) {
	h.router.POST("/media/uploads", x.bearer, h.mediaReady, h.createMediaUpload)
	h.router.PUT("/media/uploads/:id/content", x.bearer, h.mediaReady, h.uploadMediaContent)
	h.router.POST("/media/uploads/:id/complete", x.bearer, retiredUpload)
	h.router.GET("/media/assets/:id/content", x.optionalBearer, h.mediaReady, h.readMediaContent)
	h.router.DELETE("/profile/avatar", x.bearer, h.mediaReady, h.deleteAvatar)
	h.router.DELETE("/brands/:id/media/:purpose", x.bearer, h.mediaReady, h.deleteBrandMedia)
}

func (h *Handler) wishlistRoutes(x *authHTTP) {
	h.router.GET("/wishlists/shared/:token", h.wishlistsReady, x.optionalBearer, h.sharedWishlist)
	h.router.PUT("/wishlists/shared/:token/items/:item_id/reservation", h.wishlistsReady, x.bearer, h.setGiftReservation)
	h.router.DELETE("/wishlists/shared/:token/items/:item_id/reservation", h.wishlistsReady, x.bearer, h.setGiftReservation)
	routes := h.router.Group("/", x.bearer, h.wishlistsReady)
	routes.GET("/wishlists", h.listWishlists)
	routes.POST("/wishlists", h.createWishlist)
	routes.GET("/wishlists/:id", h.getWishlist)
	routes.PATCH("/wishlists/:id", h.patchWishlist)
	routes.DELETE("/wishlists/:id", h.deleteWishlist)
	routes.POST("/wishlists/:id/items", h.addWishlistItem)
	routes.PATCH("/wishlists/:id/items/:item_id", h.patchWishlistItem)
	routes.DELETE("/wishlists/:id/items/:item_id", h.deleteWishlistItem)
	routes.POST("/wishlists/:id/items/reorder", h.reorderWishlist)
	routes.POST("/wishlists/:id/share", h.shareWishlist)
	routes.DELETE("/wishlists/:id/share", h.unshareWishlist)
}
