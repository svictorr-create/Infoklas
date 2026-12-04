package ua.school.infoklas.tv;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Після ввімкнення телевізора відкриває ІнфоКлас ТВ (якщо адресу сервера вже задано й автозапуск увімкнено). */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        var prefs = ctx.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        if (prefs.getString("server", null) == null || !prefs.getBoolean("autostart", true)) return;
        try {
            Intent i = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception ignored) { /* новіші версії Android можуть заборонити запуск у фоні */ }
    }
}
