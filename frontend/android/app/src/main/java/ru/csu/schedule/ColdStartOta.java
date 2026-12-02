package ru.csu.schedule;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.plugin.WebView;
import ee.forgr.capacitor_updater.BundleInfo;
import ee.forgr.capacitor_updater.BundleStatus;
import ee.forgr.capacitor_updater.CapgoUpdater;
import ee.forgr.capacitor_updater.Logger;

@CapacitorPlugin(name = "ColdStartOta")
public class ColdStartOta extends Plugin {
    private static final String PENDING = "iit.ota.pending";
    private static final String NATIVE_VERSION = "iit.ota.nativeVersion";
    private static boolean prepared;

    // Формат состояния и установка принадлежат закреплённой версии Capgo.
    private static CapgoUpdater updater(Activity activity) {
        CapgoUpdater updater = new CapgoUpdater(new Logger("IitColdStartOta"));
        updater.activity = activity;
        updater.appContext = activity.getApplicationContext();
        updater.documentsDir = activity.getFilesDir();
        updater.noBackupDir = activity.getNoBackupFilesDir();
        updater.prefs = activity.getSharedPreferences(WebView.WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE);
        updater.editor = updater.prefs.edit();
        updater.CAP_SERVER_PATH = WebView.CAP_SERVER_PATH;
        return updater;
    }

    static void prepare(Activity activity) {
        if (prepared) return;
        prepared = true;
        CapgoUpdater updater = updater(activity);
        SharedPreferences prefs = updater.prefs;
        int versionCode = BuildConfig.VERSION_CODE;
        String pending = prefs.getString(PENDING, "");
        BundleInfo current = updater.getCurrentBundle();
        if (prefs.getInt(NATIVE_VERSION, 0) != versionCode) {
            if (!current.isBuiltin()) updater.reset();
            prefs.edit().remove(PENDING).putInt(NATIVE_VERSION, versionCode).commit();
            return;
        }

        if (!current.isBuiltin() && current.getStatus() != BundleStatus.SUCCESS) {
            // Процесс мог завершиться до того, как сработал таймер Capgo.
            updater.setError(current);
            BundleInfo fallback = updater.getFallbackBundle();
            if (fallback.getId().equals(current.getId()) || fallback.isErrorStatus() || !updater.set(fallback)) {
                updater.reset();
            }
        }
        if (!pending.isEmpty()) {
            prefs.edit().remove(PENDING).commit();
            BundleInfo candidate = updater.getBundleInfo(pending);
            if (!candidate.getId().equals(updater.getCurrentBundle().getId()) && isVerified(candidate)) {
                updater.set(candidate);
            }
        }
    }

    private static boolean isVerified(BundleInfo bundle) {
        return bundle.isBuiltin() || (bundle.getChecksum().matches("[0-9a-f]{64}")
            && (bundle.getStatus() == BundleStatus.PENDING || bundle.getStatus() == BundleStatus.SUCCESS));
    }

    private boolean enabled() {
        return !getBridge().getConfig().getPluginConfiguration("CapacitorUpdater").getString("publicKey", "").isEmpty();
    }

    @PluginMethod
    public void isEnabled(PluginCall call) {
        call.resolve(new JSObject().put("enabled", enabled()));
    }

    @PluginMethod
    public void keepPending(PluginCall call) {
        if (!enabled()) {
            call.reject("OTA не настроено");
            return;
        }
        CapgoUpdater updater = updater(getActivity());
        String pending = updater.prefs.getString(PENDING, "");
        if (!pending.isEmpty()) {
            BundleInfo bundle = updater.getBundleInfo(pending);
            String version = bundle.isBuiltin() ? "builtin" : bundle.getVersionName();
            if (!version.equals(call.getString("version"))) updater.prefs.edit().remove(PENDING).commit();
        }
        call.resolve();
    }

    @PluginMethod
    public void stage(PluginCall call) {
        String id = call.getString("id", "");
        CapgoUpdater updater = updater(getActivity());
        if (!enabled() || !id.matches("builtin|[0-9A-Za-z]{10}") || !isVerified(updater.getBundleInfo(id))) {
            call.reject("Сборка OTA не проверена");
            return;
        }
        if (updater.prefs.edit().putString(PENDING, id).commit()) call.resolve();
        else call.reject("Не удалось сохранить обновление OTA");
    }
}
