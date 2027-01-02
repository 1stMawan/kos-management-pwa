package com.kosku.app;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Serves the bundled PWA from the APK assets on the virtual HTTPS origin
 * https://appassets.androidplatform.net/ (the same origin AndroidX
 * WebViewAssetLoader uses). A real HTTPS origin keeps service workers, ES
 * modules and IndexedDB working exactly as they do on GitHub Pages, without
 * any network access.
 */
final class AssetServer {

    static final String HOST = "appassets.androidplatform.net";
    static final String BASE_URL = "https://" + HOST + "/";
    static final String START_URL = BASE_URL + "index.html";

    private static final String ASSET_ROOT = "www";
    private static final Map<String, String> MIME_TYPES = new HashMap<>();

    static {
        MIME_TYPES.put("html", "text/html");
        MIME_TYPES.put("htm", "text/html");
        MIME_TYPES.put("css", "text/css");
        MIME_TYPES.put("js", "application/javascript");
        MIME_TYPES.put("mjs", "application/javascript");
        MIME_TYPES.put("json", "application/json");
        MIME_TYPES.put("webmanifest", "application/manifest+json");
        MIME_TYPES.put("png", "image/png");
        MIME_TYPES.put("jpg", "image/jpeg");
        MIME_TYPES.put("jpeg", "image/jpeg");
        MIME_TYPES.put("svg", "image/svg+xml");
        MIME_TYPES.put("ico", "image/x-icon");
        MIME_TYPES.put("woff2", "font/woff2");
        MIME_TYPES.put("woff", "font/woff");
        MIME_TYPES.put("txt", "text/plain");
    }

    private AssetServer() {
    }

    static boolean isAppUrl(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && HOST.equals(uri.getHost());
    }

    /**
     * Resolve a request to a bundled asset, or null when the request is not for
     * the virtual app origin (the WebView should handle it normally).
     */
    static WebResourceResponse intercept(Context context, WebResourceRequest request) {
        if (request == null || !isAppUrl(request.getUrl())) {
            return null;
        }
        String method = request.getMethod();
        if (method != null && !"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return response("text/plain", 405, "Method Not Allowed", new byte[0]);
        }
        String path = request.getUrl().getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/index.html";
        }
        if (path.endsWith("/")) {
            path = path + "index.html";
        }
        String relative = path.substring(1);
        if (relative.contains("..") || relative.startsWith("/")) {
            return response("text/plain", 404, "Not Found", new byte[0]);
        }
        String assetPath = ASSET_ROOT + "/" + relative;
        String extension = extensionOf(relative);
        String mime = MIME_TYPES.get(extension);
        if (mime == null) {
            mime = "application/octet-stream";
        }
        try (InputStream stream = context.getAssets().open(assetPath)) {
            // Buffer the asset in memory: returning the raw AssetInputStream makes the
            // WebView crash with "AssetInputStream is closed" when it re-reads the stream.
            byte[] bytes = readAll(stream);
            String encoding = mime.startsWith("text/") || mime.endsWith("json")
                    || mime.endsWith("javascript") || mime.endsWith("manifest+json")
                    ? "utf-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Content-Length", Integer.toString(bytes.length));
            return new WebResourceResponse(mime, encoding, 200, "OK", headers,
                    new ByteArrayInputStream(bytes));
        } catch (IOException e) {
            return response("text/plain", 404, "Not Found", new byte[0]);
        }
    }

    private static byte[] readAll(InputStream stream) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = stream.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private static String extensionOf(String path) {
        int slash = path.lastIndexOf('/');
        int dot = path.lastIndexOf('.');
        if (dot < 0 || dot < slash) {
            return "";
        }
        return path.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static WebResourceResponse response(String mime, int status, String reason, byte[] body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(mime, "utf-8", status, reason, headers,
                new ByteArrayInputStream(body));
    }
}
