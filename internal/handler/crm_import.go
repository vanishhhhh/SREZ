package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"srez/internal/entities"
	"srez/internal/usecase"
)

func (h *Handler) crmImports(c *gin.Context) {
	brand, ok := resourceID(c)
	if !ok {
		return
	}
	conn, ok := crmRouteID(c, "connection_id")
	if !ok {
		return
	}
	snapshot, ok := crmRouteID(c, "snapshot_id")
	if !ok {
		return
	}
	scope := usecase.ImportScope{Brand: brand, Connection: conn, Snapshot: snapshot, Actor: actor(c)}
	ctx := c.Request.Context()
	var out usecase.ImportSession
	var err error
	status := http.StatusOK
	if c.Param("import_id") == "" {
		var request struct {
			After string `json:"after"`
		}
		if !decodeCRM(c, &request) {
			return
		}
		out, err = h.crm.ImportPreview(ctx, scope, request.After)
		status = http.StatusCreated
	} else {
		id, ok := crmRouteID(c, "import_id")
		if !ok {
			return
		}
		switch c.Request.Method {
		case http.MethodGet:
			out, err = h.crm.ImportSession(ctx, scope, id)
		case http.MethodPut:
			var request struct {
				Revision string `json:"revision"`
				Items    []struct {
					Item     *int                     `json:"item"`
					Price    *int64                   `json:"price,omitempty,string"`
					Category entities.ProductCategory `json:"category"`
				} `json:"items"`
			}
			if !decodeCRM(c, &request) {
				return
			}
			choices := make([]usecase.ImportChoice, len(request.Items))
			for i, item := range request.Items {
				if item.Item == nil {
					crmHTTPError(c, entities.ErrInvalidValue)
					return
				}
				choices[i] = usecase.ImportChoice{Item: *item.Item, Price: item.Price, Category: item.Category}
			}
			out, err = h.crm.SelectImport(ctx, scope, id, request.Revision, choices)
		case http.MethodPost:
			var request struct {
				Revision string `json:"revision"`
			}
			if !decodeCRM(c, &request) {
				return
			}
			out, err = h.crm.ConfirmImport(ctx, scope, id, request.Revision)
			status = http.StatusAccepted
		default:
			c.Status(http.StatusMethodNotAllowed)
			return
		}
	}
	if err != nil {
		crmHTTPError(c, err)
		return
	}
	c.JSON(status, out)
}
