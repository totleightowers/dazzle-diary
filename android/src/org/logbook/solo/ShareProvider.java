package org.logbook.solo;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** Private generated files only. The chooser grants read access to a single URI. */
public final class ShareProvider extends ContentProvider {
    static final String AUTHORITY = "org.logbook.solo.shares";
    static final long TTL = 24 * 60 * 60 * 1000L;
    static File folder(Context c) {
        File dir = new File(c.getCacheDir(), "shares");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }
    static void cleanup(Context c) {
        File[] files = folder(c).listFiles();
        if (files != null) for (File f : files)
            if (System.currentTimeMillis() - f.lastModified() > TTL) f.delete();
    }
    private File resolve(Uri uri) {
        String name = uri.getLastPathSegment();
        if (!AUTHORITY.equals(uri.getAuthority()) || uri.getPathSegments().size()!=1 ||
            name == null || !name.matches("[a-f0-9-]{36}\\.(png|html)")) return null;
        File f = new File(folder(getContext()), name);
        return f.isFile() && System.currentTimeMillis()-f.lastModified() <= TTL ? f : null;
    }
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return resolve(uri)==null ? null : uri.getLastPathSegment().endsWith(".html") ? "text/html" : "image/png"; }
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
        File f = resolve(uri);
        if (f==null || !"r".equals(mode)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(f,ParcelFileDescriptor.MODE_READ_ONLY);
    }
    @Override public Cursor query(Uri uri,String[] cols,String selection,String[] args,String order) {
        File f = resolve(uri);
        if (f==null) return null;
        if (cols==null) cols = new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(cols);
        MatrixCursor.RowBuilder row = cursor.newRow();
        for (String col:cols) {
            if (OpenableColumns.DISPLAY_NAME.equals(col)) row.add(f.getName().endsWith(".html") ? "dazzle-catalogue.html" : "dazzle-recap.png");
            else if (OpenableColumns.SIZE.equals(col)) row.add(f.length());
            else row.add(null);
        }
        return cursor;
    }
    @Override public Uri insert(Uri u,ContentValues v) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri u,String s,String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri u,ContentValues v,String s,String[] a) { throw new UnsupportedOperationException(); }
}
