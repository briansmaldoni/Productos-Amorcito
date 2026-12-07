package io.github.briansmaldoni.Presupuesto.twa;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.webkit.CookieManager;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

public class LauncherActivity extends ComponentActivity {

    private static final String APP_URL = "https://briansmaldoni.github.io/Productos-Amorcito/";
    private static final String ALLOWED_HOST = "briansmaldoni.github.io";
    private static final String ALLOWED_PATH_PREFIX = "/Productos-Amorcito";

    private static final int COLOR_BG = 0xFFFAF8F6;
    private static final int COLOR_PRIMARY = 0xFF5C4168;
    private static final int COLOR_TEXT = 0xFF261E2B;
    private static final int COLOR_TEXT_MUTED = 0xFF574B5E;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private WebView webView;
    private FrameLayout splashOverlay;
    private LinearLayout errorOverlay;

    private boolean splashDismissed = false;
    private boolean mainFrameError = false;
    private long lastBackPressMs = 0L;

    private final Runnable dismissRunnable = this::dismissSplash;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configureSystemBars();

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(COLOR_BG);
        disableForceDark(root);

        webView = new WebView(this);
        webView.setBackgroundColor(COLOR_BG);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        disableForceDark(webView);
        configureWebView(webView);

        FrameLayout.LayoutParams webParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        );
        root.addView(webView, webParams);

        errorOverlay = buildErrorOverlay();
        root.addView(errorOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        splashOverlay = buildSplashOverlay();
        root.addView(splashOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime()
            );
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) webView.getLayoutParams();
            if (lp.leftMargin != insets.left || lp.topMargin != insets.top
                    || lp.rightMargin != insets.right || lp.bottomMargin != insets.bottom) {
                lp.setMargins(insets.left, insets.top, insets.right, insets.bottom);
                webView.setLayoutParams(lp);
            }
            errorOverlay.setPadding(
                    dp(24) + insets.left,
                    dp(24) + insets.top,
                    dp(24) + insets.right,
                    dp(24) + insets.bottom
            );
            return WindowInsetsCompat.CONSUMED;
        });

        setContentView(root);
        setupBackNavigation();
        webView.loadUrl(APP_URL);
    }

    private void configureSystemBars() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(COLOR_BG);
        window.setNavigationBarColor(COLOR_BG);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.setNavigationBarDividerColor(COLOR_BG);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
            window.setStatusBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(true);
        controller.setAppearanceLightNavigationBars(true);
    }

    private void disableForceDark(View view) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            view.setForceDarkAllowed(false);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    private void configureWebView(WebView view) {
        WebView.setWebContentsDebuggingEnabled(false);

        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        }

        try {
            ServiceWorkerController swController = ServiceWorkerController.getInstance();
            ServiceWorkerWebSettings swSettings = swController.getServiceWorkerWebSettings();
            swSettings.setAllowContentAccess(false);
            swSettings.setAllowFileAccess(false);
            swSettings.setCacheMode(WebSettings.LOAD_DEFAULT);
            swController.setServiceWorkerClient(new ServiceWorkerClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                    return null;
                }
            });
        } catch (Throwable ignored) {
            // Devices without WebView ServiceWorker implementation still work via HTTP cache
        }

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView wv, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri != null ? uri.getScheme() : null;
                String host = uri != null ? uri.getHost() : null;
                String path = uri != null ? uri.getPath() : null;

                if ("https".equalsIgnoreCase(scheme)
                        && ALLOWED_HOST.equalsIgnoreCase(host)
                        && path != null
                        && path.startsWith(ALLOWED_PATH_PREFIX)) {
                    return false;
                }
                if (!request.isForMainFrame()) {
                    return true;
                }
                if ("https".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (ActivityNotFoundException ignored) {
                    }
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView wv, String url, android.graphics.Bitmap favicon) {
                mainFrameError = false;
            }

            @Override
            public void onReceivedError(WebView wv, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    mainFrameError = true;
                    errorOverlay.setVisibility(View.VISIBLE);
                    dismissSplash();
                }
            }

            @Override
            public void onPageCommitVisible(WebView wv, String url) {
                if (!mainFrameError && !splashDismissed) {
                    mainHandler.postDelayed(dismissRunnable, 4500L);
                }
            }

            @Override
            public void onPageFinished(WebView wv, String url) {
                if (mainFrameError || splashDismissed) {
                    return;
                }
                wv.postVisualStateCallback(1L, new WebView.VisualStateCallback() {
                    @Override
                    public void onComplete(long requestId) {
                        mainHandler.postDelayed(dismissRunnable, 40L);
                    }
                });
                mainHandler.postDelayed(dismissRunnable, 650L);
            }
        });
    }

    private FrameLayout buildSplashOverlay() {
        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(COLOR_BG);
        overlay.setClickable(true);
        overlay.setFocusable(true);
        disableForceDark(overlay);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.splash_logo);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        disableForceDark(logo);

        int size = dp(268);
        FrameLayout.LayoutParams logoParams = new FrameLayout.LayoutParams(size, size, Gravity.CENTER);
        overlay.addView(logo, logoParams);
        return overlay;
    }

    private LinearLayout buildErrorOverlay() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(COLOR_BG);
        box.setPadding(dp(28), dp(28), dp(28), dp(28));
        box.setVisibility(View.GONE);
        disableForceDark(box);

        TextView title = new TextView(this);
        title.setText("Sin conexión para la carga inicial");
        title.setTextColor(COLOR_TEXT);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView desc = new TextView(this);
        desc.setText("Conectate a internet una vez para descargar Presupuesto Amorcito en este teléfono.");
        desc.setTextColor(COLOR_TEXT_MUTED);
        desc.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f);
        desc.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams descLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        descLp.topMargin = dp(10);
        descLp.bottomMargin = dp(22);
        box.addView(desc, descLp);

        Button retryBtn = new Button(this);
        retryBtn.setText("Reintentar");
        retryBtn.setAllCaps(false);
        retryBtn.setTextColor(COLOR_BG);
        retryBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f);
        GradientDrawable pill = new GradientDrawable();
        pill.setColor(COLOR_PRIMARY);
        pill.setCornerRadius(dp(999));
        retryBtn.setBackground(pill);
        retryBtn.setPadding(dp(28), dp(12), dp(28), dp(12));
        retryBtn.setOnClickListener(v -> {
            errorOverlay.setVisibility(View.GONE);
            splashDismissed = false;
            splashOverlay.setAlpha(1f);
            splashOverlay.setClickable(true);
            splashOverlay.setVisibility(View.VISIBLE);
            webView.loadUrl(APP_URL);
        });
        box.addView(retryBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        return box;
    }

    private void dismissSplash() {
        if (splashDismissed || splashOverlay == null) {
            return;
        }
        splashDismissed = true;
        mainHandler.removeCallbacks(dismissRunnable);
        splashOverlay.setClickable(false);
        splashOverlay.animate()
                .alpha(0f)
                .setDuration(220L)
                .setInterpolator(new AccelerateDecelerateInterpolator())
                .withEndAction(() -> splashOverlay.setVisibility(View.GONE))
                .start();
    }

    private void setupBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (errorOverlay != null && errorOverlay.getVisibility() == View.VISIBLE) {
                    finish();
                    return;
                }
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                long now = System.currentTimeMillis();
                if (now - lastBackPressMs < 2200L) {
                    finish();
                    return;
                }
                lastBackPressMs = now;
                Toast.makeText(
                        LauncherActivity.this,
                        "Tocá Atrás de nuevo para salir",
                        Toast.LENGTH_SHORT
                ).show();
            }
        });
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
        ));
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            CookieManager.getInstance().flush();
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (webView != null) {
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) {
                parent.removeView(webView);
            }
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
