package usecase

import (
	"encoding/binary"
	"fmt"
	"math/bits"

	"srez/internal/entities"
)

const BrandVideoPurpose = "brand_campaign_video"
const brandVideoMIME = "video/webm"

var ErrVideoFormat = fmt.Errorf("%w: invalid campaign video", entities.ErrInvalidValue)

// Parse only finite EBML elements. ID retains its marker bit; size does not.
// Consume slices in place so untrusted lengths never drive allocations.
type webm []byte

func (b *webm) pop() (uint32, webm) {
	data := *b
	if len(data) < 2 {
		return 0, nil
	}
	n := bits.LeadingZeros8(data[0]) + 1
	if n > 4 || n >= len(data) {
		return 0, nil
	}
	var id uint32
	for _, v := range data[:n] {
		id = id<<8 | uint32(v)
	}
	data = data[n:]
	n = bits.LeadingZeros8(data[0]) + 1
	if n > 8 || n > len(data) {
		return 0, nil
	}
	size := uint64(data[0] & (0xff >> n))
	for _, v := range data[1:n] {
		size = size<<8 | uint64(v)
	}
	data = data[n:]
	if size == (1<<(7*n))-1 || size > uint64(len(data)) {
		return 0, nil
	}
	*b = data[size:]
	return id, data[:size]
}

// Return only a unique field, rejecting malformed siblings and duplicates.
func (b webm) field(want uint32) webm {
	var value webm
	for len(b) > 0 {
		id, body := b.pop()
		if id == 0 || id == 0x6d80 { // reject ContentEncodings (compression/encryption)
			return nil
		}
		if id == want {
			if value != nil {
				return nil
			}
			value = body
		}
	}
	return value
}

func (b webm) number() int {
	if len(b) > 4 {
		return -1
	}
	n := 0
	for _, v := range b {
		n = n<<8 | int(v)
	}
	return n
}

// A deliberately narrow WebM profile: one video track, no content
// transformations, no lacing. Validate framing, not decoded pixel data.
func validBrandVideo(data webm) bool {
	id, header := data.pop()
	if id != 0x1a45dfa3 || string(header.field(0x4282)) != "webm" {
		return false
	}
	id, segment := data.pop()
	if id != 0x18538067 || len(data) != 0 {
		return false
	}
	var width, height int
	seenFrame, seenInfo := false, false
	for len(segment) > 0 {
		kind, body := segment.pop()
		switch kind {
		case 0x114d9b74, 0x1254c367, 0x1c53bb6b, 0xec, 0xbf: // seek, tags, cues, padding, CRC
		case 0x1549a966: // Segment info
			if seenInfo || len(body.field(0x4d80)) == 0 || len(body.field(0x5741)) == 0 {
				return false
			}
			seenInfo = true
		case 0x1654ae6b: // Tracks
			if width != 0 {
				return false
			}
			track := body.field(0xae)
			if track.field(0xd7).number() != 1 || track.field(0x83).number() != 1 || string(track.field(0x86)) != "V_VP9" {
				return false
			}
			video := track.field(0xe0)
			width, height = video.field(0xb0).number(), video.field(0xba).number()
			if width < 1 || height < 1 || width > 4096 || height > 4096 {
				return false
			}
		case 0x1f43b675: // Cluster
			if !seenInfo || width == 0 || !validCluster(body, width, height, seenFrame) {
				return false
			}
			seenFrame = true
		default:
			return false
		}
	}
	return seenFrame
}

func validCluster(body webm, width, height int, previous bool) bool {
	timestamp := body.field(0xe7)
	if len(timestamp) == 0 || len(timestamp) > 8 {
		return false
	}
	found := false
	for len(body) > 0 {
		element, block := body.pop()
		switch element {
		case 0xe7, 0xa7, 0xab, 0xec, 0xbf: // timecode, position, previous size, padding, CRC
		case 0xa3: // SimpleBlock
			if !validVP9Block(block, width, height, previous || found) {
				return false
			}
			found = true
		default:
			return false
		}
	}
	return found
}

func validVP9Block(block webm, width, height int, previous bool) bool {
	// One-byte track number, signed timecode and flags, then a single VP9 frame.
	if len(block) < 14 || block[0] != 0x81 || block[3]&0x76 != 0 {
		return false
	}
	frame := block[4:]
	key := block[3]&0x80 != 0
	// Profile 0, no show-existing-frame, frame type agrees with container.
	if frame[0]&0xf8 != 0x80 || key != (frame[0]&4 == 0) {
		return false
	}
	if !key {
		return previous
	}
	if string(frame[1:4]) != "\x49\x83\x42" || frame[4]>>5 == 7 {
		return false
	}
	// Profile 0 has four colour bits followed by two 16-bit sizes minus one.
	w := int(binary.BigEndian.Uint32(frame[4:8])>>12) & 0xffff
	h := int(binary.BigEndian.Uint32(frame[6:10])>>12) & 0xffff
	return w+1 == width && h+1 == height
}
