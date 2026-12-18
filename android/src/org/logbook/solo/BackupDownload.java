package org.logbook.solo;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Base64OutputStream;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** One new document. Never expose a partial Downloads entry or overwrite a previous backup. */
final class BackupDownload {
    static final String NAME = "dazzle-diary-backup.json";
    private final ContentResolver resolver;
    private Uri item;
    private OutputStream out;
    private long size;

    BackupDownload(ContentResolver resolver) { this.resolver = resolver; }

    // Older devices supply a destination from ACTION_CREATE_DOCUMENT.
    synchronized boolean begin(Uri chosen) {
        if (item != null) return false;
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, NAME);
                values.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            } else {
                if (chosen == null || !"content".equals(chosen.getScheme())) return false;
                item = chosen;
            }
            if (item == null) return false;
            OutputStream stream = resolver.openOutputStream(item);
            if (stream == null) throw new IOException();
            out = new BufferedOutputStream(stream, 65536);
            size = 0;
            return true;
        } catch (Exception e) { abort(); return false; }
    }

    synchronized boolean text(String value) {
        if (out == null || value == null || value.length() > 32768) return false;
        try {
            byte[] utf8 = value.getBytes(StandardCharsets.UTF_8);
            out.write(utf8);
            size += utf8.length;
            return true;
        } catch (IOException e) { abort(); return false; }
    }

    // The image never enters the renderer. Close the encoder to emit padding
    // while keeping the surrounding JSON stream open for the next record.
    synchronized boolean media(File file) {
        if (out == null || file == null || !file.isFile()) return false;
        long length = file.length();
        if (length <= 0 || length > 12 * 1024 * 1024) return false;
        try (FileInputStream in = new FileInputStream(file);
             Base64OutputStream encoded = new Base64OutputStream(out, Base64.NO_WRAP | Base64.NO_CLOSE)) {
            byte[] block = new byte[32768];
            long copied = 0;
            int count;
            while ((count = in.read(block)) != -1) {
                encoded.write(block, 0, count);
                copied += count;
            }
            if (copied != length) throw new IOException();
            size += ((copied + 2) / 3) * 4;
        } catch (IOException e) { abort(); return false; }
        return true;
    }

    synchronized long finish() {
        if (out == null) return -1;
        try {
            out.flush();
            out.close();
            out = null;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                if (resolver.update(item, values, null, null) != 1) throw new IOException();
            }
            item = null;
            return size;
        } catch (Exception e) { abort(); return -1; }
    }

    synchronized void abort() {
        if (out != null) {
            try { out.close(); } catch (Exception ignored) {}
            out = null;
        }
        if (item != null) {
            // Only delete an unpublished row we inserted, never a user-chosen URI.
            if (Build.VERSION.SDK_INT >= 29) {
                try { resolver.delete(item, null, null); } catch (Exception ignored) {}
            }
            item = null;
        }
    }
}
