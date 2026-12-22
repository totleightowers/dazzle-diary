package org.logbook.solo;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.ExifInterface;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Disposable card previews. Called on the WebView request thread, never on
 * the UI thread. Keep only one sampled bitmap in flight, even on a fast fling. */
final class CoverThumbnails {
    private static final int EDGE = 512;
    private final File directory;

    CoverThumbnails(File cacheDir) {
        directory = new File(cacheDir, "cover-thumbs-v1");
    }

    synchronized void forget(File source) {
        new File(directory, source.getName()).delete();
    }

    // A missing, unsupported or evicted preview falls back to the original.
    synchronized InputStream open(File source) {
        File target = new File(directory, source.getName());
        File temp = null;
        Bitmap bitmap = null;
        try {
            if (target.length() > 0 && target.lastModified() >= source.lastModified())
                return new FileInputStream(target);

            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(source.getPath(), opts);
            int edge = Math.max(opts.outWidth, opts.outHeight);
            if (edge <= EDGE || opts.outWidth <= 0 || opts.outHeight <= 0) return null;
            // BitmapFactory ignores EXIF rotation. Leave rotated photos to
            // the browser so a portrait doesn't turn sideways on its card.
            if ("image/jpeg".equals(opts.outMimeType)) {
                int orientation = new ExifInterface(source.getPath()).getAttributeInt(
                        ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                if (orientation > ExifInterface.ORIENTATION_NORMAL) return null;
            }
            if (!directory.isDirectory() && !directory.mkdirs()) return null;
            opts.inJustDecodeBounds = false;
            opts.inSampleSize = 1;
            while (edge / opts.inSampleSize >= 2 * EDGE) opts.inSampleSize *= 2;
            bitmap = BitmapFactory.decodeFile(source.getPath(), opts);
            if (bitmap == null) return null;
            float scale = (float) EDGE / Math.max(bitmap.getWidth(), bitmap.getHeight());
            Bitmap preview = Bitmap.createScaledBitmap(bitmap,
                    Math.max(1, Math.round(bitmap.getWidth() * scale)),
                    Math.max(1, Math.round(bitmap.getHeight() * scale)), true);
            if (preview != bitmap) bitmap.recycle();
            bitmap = preview;

            temp = File.createTempFile("preview", ".tmp", directory);
            try (FileOutputStream out = new FileOutputStream(temp)) {
                if (!bitmap.compress(Bitmap.CompressFormat.WEBP, 85, out)) return null;
            }
            if (!temp.renameTo(target)) return null;
            return new FileInputStream(target);
        } catch (IOException | RuntimeException | OutOfMemoryError e) {
            return null;
        } finally {
            if (bitmap != null) bitmap.recycle();
            if (temp != null) temp.delete();
        }
    }
}
