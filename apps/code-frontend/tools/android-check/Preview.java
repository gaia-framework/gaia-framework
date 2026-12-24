package org.gaiaframework.previewcheck;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.*;
import java.io.*;
import java.nio.charset.StandardCharsets;

// Installed only on a new temporary emulator. No JavaScript, bridge, URL input or network permission.
public final class Preview extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        WebView view = new WebView(this);
        view.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        setContentView(view);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(false);
        settings.setBlockNetworkLoads(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
            }
            @Override public void onPageFinished(WebView v, String url) {
                v.postVisualStateCallback(1, new WebView.VisualStateCallback() {
                    @Override public void onComplete(long id) {
                        if (!v.isAttachedToWindow()) return;
                        Bitmap image = Bitmap.createBitmap(v.getWidth(), v.getHeight(), Bitmap.Config.ARGB_8888);
                        v.draw(new Canvas(image));
                        try (FileOutputStream out = openFileOutput("capture.tmp", MODE_PRIVATE)) {
                            if (!image.compress(Bitmap.CompressFormat.PNG, 100, out)) throw new IOException();
                        } catch (IOException error) {
                            throw new IllegalStateException(error);
                        } finally {
                            image.recycle();
                        }
                        if (!getFileStreamPath("capture.tmp").renameTo(getFileStreamPath("capture.png"))) {
                            throw new IllegalStateException("Capture not saved");
                        }
                    }
                });
            }
        });
        try (InputStream input = getAssets().open("preview.html")) {
            String html = new String(input.readAllBytes(), StandardCharsets.UTF_8);
            view.loadDataWithBaseURL("https://preview.invalid/", html, "text/html", "utf-8", null);
        } catch (IOException error) {
            throw new IllegalStateException(error);
        }
    }
}
