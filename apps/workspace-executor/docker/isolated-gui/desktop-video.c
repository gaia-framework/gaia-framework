/* Fixed-format encoder for the private 1280x800 Xvfb display. Output is a VP8 IVF pipe. */
#define _POSIX_C_SOURCE 200809L
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/Xfixes.h>
#include <libyuv/convert.h>
#include <vpx/vp8cx.h>
#include <vpx/vpx_encoder.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { width = 1280, height = 800, max_frame_bytes = 262144, detail_bytes_per_second = 384000 };
static const int64_t second = 1000000000;

static int64_t monotonic_ns(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC, &t) != 0) return -1;
    return t.tv_sec * second + t.tv_nsec;
}

static void put_le(uint8_t *out, uint64_t value, unsigned bytes) {
    for (unsigned i = 0; i < bytes; ++i) out[i] = (uint8_t)(value >> (i * 8));
}

/* XFixes cursor colors are premultiplied ARGB. XGetImage omits the pointer. */
static void draw_cursor(XImage *screen, const XFixesCursorImage *cursor) {
    for (int y = 0; y < cursor->height; ++y) {
        int sy = cursor->y - cursor->yhot + y;
        if (sy < 0 || sy >= height) continue;
        for (int x = 0; x < cursor->width; ++x) {
            int sx = cursor->x - cursor->xhot + x;
            if (sx < 0 || sx >= width) continue;
            uint32_t argb = (uint32_t)cursor->pixels[(size_t)y * cursor->width + x];
            unsigned alpha = argb >> 24;
            uint8_t *pixel = (uint8_t *)screen->data + sy * screen->bytes_per_line + sx * 4;
            for (unsigned c = 0; c < 3; ++c) {
                unsigned color = ((argb >> (c * 8)) & 255) + (pixel[c] * (255 - alpha) + 127) / 255;
                pixel[c] = (uint8_t)(color > 255 ? 255 : color);
            }
        }
    }
}

static int capture(Display *display, vpx_image_t *frame, int show_cursor) {
    XImage *screen = XGetImage(display, DefaultRootWindow(display), 0, 0, width, height, AllPlanes, ZPixmap);
    if (!screen) return -1;
    int result = -1;
    if (screen->bits_per_pixel == 32 && screen->byte_order == LSBFirst && screen->bytes_per_line >= width * 4
        && screen->red_mask == 0xff0000 && screen->green_mask == 0xff00 && screen->blue_mask == 0xff) {
        XFixesCursorImage *cursor = show_cursor ? XFixesGetCursorImage(display) : NULL;
        if (cursor) {
            if (cursor->width <= 512 && cursor->height <= 512) draw_cursor(screen, cursor);
            XFree(cursor);
        }
        result = ARGBToI420((uint8_t *)screen->data, screen->bytes_per_line,
            frame->planes[0], frame->stride[0], frame->planes[1], frame->stride[1],
            frame->planes[2], frame->stride[2], width, height);
    }
    XDestroyImage(screen);
    return result;
}

/* Zero-lag VP8 emits one visible frame per capture. If its high-detail budget is
 * exhausted, discard this frame and restart the prediction chain in ordinary CBR. */
static int write_frames(vpx_codec_ctx_t *codec, int detailed, int64_t *credit) {
    vpx_codec_iter_t iter = NULL;
    const vpx_codec_cx_pkt_t *packet;
    while ((packet = vpx_codec_get_cx_data(codec, &iter))) {
        if (packet->kind != VPX_CODEC_CX_FRAME_PKT) continue;
        size_t size = packet->data.frame.sz;
        if (detailed && (size > max_frame_bytes || size > (size_t)*credit)) return 1;
        if (size > max_frame_bytes || size < 3) return -1;
        if (detailed) *credit -= (int64_t)size;
        uint8_t header[12];
        put_le(header, size, 4);
        put_le(header + 4, packet->data.frame.pts, 8);
        if (fwrite(header, 1, sizeof header, stdout) != sizeof header ||
            fwrite(packet->data.frame.buf, 1, size, stdout) != size || fflush(stdout) == EOF) return -1;
    }
    return 0;
}

static int stream(Display *display, vpx_codec_ctx_t *codec, vpx_image_t *frame, vpx_codec_enc_cfg_t *cfg, unsigned fps, int show_cursor) {
    uint8_t header[32] = {'D','K','I','F',0,0,32,0,'V','P','8','0'};
    put_le(header + 12, width, 2); put_le(header + 14, height, 2);
    put_le(header + 16, fps, 4); put_le(header + 20, 1, 4);
    if (fwrite(header, 1, sizeof header, stdout) != sizeof header) return 1;
    int64_t start = monotonic_ns(), previous = -1;
    if (start < 0) return 1;
    int detailed = 1, needs_keyframe = 0;
    int64_t credit = max_frame_bytes, last_capture = start, next_sync = start;
    for (;;) {
        int64_t now = monotonic_ns();
        if (now < start) return 1;
        int64_t tick = (now - start) / second * fps + (now - start) % second * fps / second;
        // A late capture still references the previous encoded frame. Keep delta records
        // contiguous and realign the media clock at an independently decodable frame.
        // A gap introduced by the relay therefore still invalidates prediction.
        int sync = needs_keyframe || now >= next_sync;
        int64_t pts = sync ? tick : previous + 1;
        if (detailed) {
            int64_t elapsed = now - last_capture;
            credit += elapsed >= second ? detail_bytes_per_second : elapsed * detail_bytes_per_second / second;
            if (credit > max_frame_bytes) credit = max_frame_bytes;
        }
        last_capture = now;
        long flags = sync ? VPX_EFLAG_FORCE_KF : 0;
        if (sync) next_sync = now + second;
        if (capture(display, frame, show_cursor) != 0 ||
            vpx_codec_encode(codec, frame, pts, 1, flags, VPX_DL_REALTIME) != VPX_CODEC_OK) return 1;
        int result = write_frames(codec, detailed, &credit);
        if (result < 0) return 1;
        needs_keyframe = result > 0;
        if (needs_keyframe) {
            detailed = 0;
            cfg->rc_max_quantizer = 63;
            cfg->rc_target_bitrate = 800;
            if (vpx_codec_enc_config_set(codec, cfg) != VPX_CODEC_OK) return 1;
        }
        previous = pts;
        int64_t deadline = start + ((tick + 1) * second + fps - 1) / fps;
        struct timespec next = {deadline / second, deadline % second};
        int error;
        do { error = clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL); } while (error == EINTR);
        if (error) return 1;
    }
}

int main(int argc, char **argv) {
    if (argc > 3 || (argc == 3 && strcmp(argv[2], "local-cursor")) || (argc >= 2 && strcmp(argv[1], "30") && strcmp(argv[1], "12") && strcmp(argv[1], "60"))) return 1;
    const unsigned fps = argc >= 2 ? (unsigned)atoi(argv[1]) : 12;
    Display *display = XOpenDisplay(":99");
    if (!display) return 1;
    int major = 2, minor = 0, event, error;
    if (!XFixesQueryExtension(display, &event, &error) || !XFixesQueryVersion(display, &major, &minor) || major < 1 ||
        DisplayWidth(display, DefaultScreen(display)) != width || DisplayHeight(display, DefaultScreen(display)) != height) return 1;
    vpx_codec_iface_t *vp8 = vpx_codec_vp8_cx();
    vpx_codec_enc_cfg_t cfg;
    if (vpx_codec_enc_config_default(vp8, &cfg, 0) != VPX_CODEC_OK) return 1;
    cfg.g_w = width; cfg.g_h = height; cfg.g_threads = 1; cfg.g_lag_in_frames = 0;
    cfg.g_timebase.num = 1; cfg.g_timebase.den = fps; cfg.kf_max_dist = fps;
    /* Preserve stationary UI colors across the periodic decoder recovery frames. */
    cfg.rc_min_quantizer = 0; cfg.rc_max_quantizer = 0;
    cfg.rc_target_bitrate = 2000; cfg.rc_end_usage = VPX_CBR;
    vpx_codec_ctx_t codec;
    if (vpx_codec_enc_init(&codec, vp8, &cfg, 0) != VPX_CODEC_OK ||
        vpx_codec_control(&codec, VP8E_SET_CPUUSED, 8) != VPX_CODEC_OK) return 1;
    vpx_image_t *frame = vpx_img_alloc(NULL, VPX_IMG_FMT_I420, width, height, 32);
    int result = frame ? stream(display, &codec, frame, &cfg, fps, argc < 3) : 1;
    if (frame) vpx_img_free(frame);
    vpx_codec_destroy(&codec);
    XCloseDisplay(display);
    return result;
}
