package live.nlabs.bible.car;

import android.content.Context;
import android.net.Uri;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Provides the browsable Bible catalog for Android Auto ({@link BibleCarMediaService}).
 *
 * <p>Reads {@code car-catalog.json} written by the Angular app (in {@code Context.getFilesDir()})
 * so the car screen always matches the user's selected language, version, narrator and last-played
 * chapter. Falls back to the bundled 66-book Portuguese ARA catalog if the app has not synced yet.
 *
 * <p>Audio URIs resolve offline-first from {@code <filesDir>/audios/} before falling back to the
 * R2 CDN.
 */
public final class BibleCarCatalog {

    public static final String ROOT_ID = "root";
    public static final String RECENT_ID = "recent";
    public static final String DOWNLOADED_ID = "downloaded";
    public static final String PSALMS_ID = "psalms";
    public static final String OT_ID = "ot";
    public static final String NT_ID = "nt";
    public static final String BOOK_PREFIX = "book:";
    public static final String CHAPTER_PREFIX = "chapter:";

    public static final String CATALOG_FILE_NAME = "car-catalog.json";
    public static final String AUDIO_DIR_NAME = "audios";
    public static final String DEFAULT_CDN_BASE =
            "https://pub-7db5ca77d7e14ca79a36013b9fc40870.r2.dev/audios/pt/ARA/";
    public static final String ARTIST_NAME = "Bíblia Narrada";

    private static final Pattern SEARCH_CHAPTER_PATTERN = Pattern.compile("^(.*?)\\s+(\\d+)\\s*$");

    public static final class Book {
        public final int index;
        public final String iso;
        public final String abbrev;
        public final String name;
        public final int chapters;
        public final boolean isOldTestament;

        public Book(int index, String iso, String abbrev, String name, int chapters, boolean isOldTestament) {
            this.index = index;
            this.iso = iso;
            this.abbrev = abbrev;
            this.name = name;
            this.chapters = chapters;
            this.isOldTestament = isOldTestament;
        }
    }

    public static final class LastPlayed {
        public final int bookIdx;
        public final int chapter;
        public final String title;
        public final String trackId;

        public LastPlayed(int bookIdx, int chapter, String title, String trackId) {
            this.bookIdx = bookIdx;
            this.chapter = chapter;
            this.title = title;
            this.trackId = trackId;
        }
    }

    public static final class ChapterPlaybackQueue {
        public final List<MediaItem> items;
        public final int startIndex;

        public ChapterPlaybackQueue(List<MediaItem> items, int startIndex) {
            this.items = items;
            this.startIndex = startIndex;
        }
    }

    private final File filesDir;
    private final String version;
    private final String versionLabel;
    @Nullable
    private final String narrator;
    @Nullable
    private final String defaultNarrator;
    private final String ext;
    private final String cdnBase;
    @Nullable
    private final LastPlayed lastPlayed;
    private final List<Book> books;
    private final Map<Integer, Book> booksByIndex;

    public BibleCarCatalog(
            @Nullable File filesDir,
            String version,
            String versionLabel,
            @Nullable String narrator,
            @Nullable String defaultNarrator,
            String ext,
            String cdnBase,
            @Nullable LastPlayed lastPlayed,
            List<Book> books
    ) {
        this.filesDir = filesDir;
        this.version = version;
        this.versionLabel = versionLabel;
        this.narrator = narrator;
        this.defaultNarrator = defaultNarrator;
        this.ext = ext;
        this.cdnBase = cdnBase.endsWith("/") ? cdnBase : cdnBase + "/";
        this.lastPlayed = lastPlayed;
        this.books = Collections.unmodifiableList(new ArrayList<>(books));
        Map<Integer, Book> map = new LinkedHashMap<>();
        for (Book b : this.books) {
            map.put(b.index, b);
        }
        this.booksByIndex = Collections.unmodifiableMap(map);
    }

    @NonNull
    public static BibleCarCatalog load(@NonNull Context context) {
        return loadFromDirectory(context.getFilesDir());
    }

    @NonNull
    public static BibleCarCatalog loadFromDirectory(@Nullable File filesDir) {
        if (filesDir != null) {
            File catalogFile = new File(filesDir, CATALOG_FILE_NAME);
            if (catalogFile.isFile()) {
                try {
                    String raw = readUtf8(catalogFile);
                    BibleCarCatalog parsed = parseJson(raw, filesDir);
                    if (parsed != null && !parsed.books.isEmpty()) {
                        return parsed;
                    }
                } catch (Exception ignored) {
                    // Fall back to default Portuguese ARA catalog.
                }
            }
        }
        return defaultCatalog(filesDir);
    }

    @Nullable
    public static BibleCarCatalog parseJson(@NonNull String json, @Nullable File filesDir) {
        try {
            JSONObject obj = new JSONObject(json);
            String version = obj.optString("version", "ara");
            String versionLabel = obj.optString("versionLabel", version.toUpperCase(Locale.ROOT));
            String narrator = obj.has("narrator") && !obj.isNull("narrator") ? obj.optString("narrator", null) : null;
            String defaultNarrator = obj.has("defaultNarrator") && !obj.isNull("defaultNarrator")
                    ? obj.optString("defaultNarrator", null)
                    : null;
            String ext = obj.optString("ext", "mp3");
            String cdnBase = obj.optString("cdnBase", DEFAULT_CDN_BASE);

            LastPlayed last = null;
            JSONObject lp = obj.optJSONObject("lastPlayed");
            if (lp != null && lp.has("bookIdx") && lp.has("chapter")) {
                last = new LastPlayed(
                        lp.optInt("bookIdx", -1),
                        lp.optInt("chapter", 1),
                        lp.optString("title", ""),
                        lp.optString("trackId", "")
                );
            }

            JSONArray arr = obj.optJSONArray("books");
            if (arr == null || arr.length() == 0) {
                return null;
            }
            List<Book> parsedBooks = new ArrayList<>(arr.length());
            for (int i = 0; i < arr.length(); i++) {
                JSONObject b = arr.optJSONObject(i);
                if (b == null) continue;
                int index = b.optInt("index", i);
                String iso = b.optString("iso", "");
                String abbrev = b.optString("abbrev", "");
                String name = b.optString("name", iso);
                int chapters = b.optInt("chapters", 0);
                String testament = b.optString("testament", index < 39 ? "OT" : "NT");
                if (chapters > 0 && !iso.isEmpty()) {
                    parsedBooks.add(new Book(index, iso, abbrev, name, chapters, "OT".equalsIgnoreCase(testament)));
                }
            }
            return new BibleCarCatalog(filesDir, version, versionLabel, narrator, defaultNarrator, ext, cdnBase, last, parsedBooks);
        } catch (Exception e) {
            return null;
        }
    }

    @NonNull
    public static BibleCarCatalog defaultCatalog(@Nullable File filesDir) {
        return new BibleCarCatalog(
                filesDir,
                "ara",
                "Almeida Revista e Atualizada",
                null,
                null,
                "mp3",
                DEFAULT_CDN_BASE,
                null,
                buildDefaultPortugueseBooks()
        );
    }

    public List<Book> getBooks() {
        return books;
    }

    @Nullable
    public LastPlayed getLastPlayed() {
        return lastPlayed;
    }

    @NonNull
    public MediaItem getRootItem() {
        return buildBrowsableItem(ROOT_ID, ARTIST_NAME, versionLabel, MediaMetadata.MEDIA_TYPE_FOLDER_MIXED);
    }

    @NonNull
    public List<MediaItem> getChildren(@NonNull String parentId) {
        if (ROOT_ID.equals(parentId)) {
            List<MediaItem> roots = new ArrayList<>();
            if (lastPlayed != null && booksByIndex.containsKey(lastPlayed.bookIdx)) {
                Book b = booksByIndex.get(lastPlayed.bookIdx);
                if (b != null && lastPlayed.chapter >= 1 && lastPlayed.chapter <= b.chapters) {
                    String title = lastPlayed.title.isEmpty()
                            ? (b.name + " " + lastPlayed.chapter)
                            : lastPlayed.title;
                    roots.add(buildPlayableChapterItem(
                            RECENT_ID,
                            "Continuar: " + title,
                            b.name,
                            resolveAudioUriString(b, lastPlayed.chapter)
                    ));
                }
            }
            if (!getDownloadedBooks().isEmpty()) {
                roots.add(buildBrowsableItem(
                        DOWNLOADED_ID,
                        "Baixados",
                        "Disponíveis offline",
                        MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
                ));
            }
            Book psalms = booksByIndex.get(18);
            if (psalms != null) {
                roots.add(buildBrowsableItem(
                        PSALMS_ID,
                        psalms.name,
                        psalms.chapters + " capítulos",
                        MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
                ));
            }
            roots.add(buildBrowsableItem(
                    OT_ID,
                    "Antigo Testamento",
                    countTestament(true) + " livros",
                    MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
            ));
            roots.add(buildBrowsableItem(
                    NT_ID,
                    "Novo Testamento",
                    countTestament(false) + " livros",
                    MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
            ));
            return roots;
        }

        if (OT_ID.equals(parentId)) {
            return buildBookItems(true);
        }

        if (NT_ID.equals(parentId)) {
            return buildBookItems(false);
        }

        if (DOWNLOADED_ID.equals(parentId)) {
            List<MediaItem> items = new ArrayList<>();
            for (Book b : getDownloadedBooks()) {
                items.add(buildBookFolderItem(b));
            }
            return items;
        }

        if (PSALMS_ID.equals(parentId)) {
            Book psalms = booksByIndex.get(18);
            return psalms != null ? buildChapterItems(psalms) : Collections.emptyList();
        }

        if (parentId.startsWith(BOOK_PREFIX)) {
            Book b = parseBookFromId(parentId);
            return b != null ? buildChapterItems(b) : Collections.emptyList();
        }

        return Collections.emptyList();
    }

    @Nullable
    public MediaItem getItem(@NonNull String mediaId) {
        if (ROOT_ID.equals(mediaId)) {
            return getRootItem();
        }
        if (RECENT_ID.equals(mediaId) && lastPlayed != null) {
            Book b = booksByIndex.get(lastPlayed.bookIdx);
            if (b != null) {
                return buildChapterItem(b, lastPlayed.chapter);
            }
        }
        if (PSALMS_ID.equals(mediaId)) {
            Book psalms = booksByIndex.get(18);
            return psalms != null ? buildBookFolderItem(psalms) : null;
        }
        if (mediaId.startsWith(BOOK_PREFIX)) {
            Book b = parseBookFromId(mediaId);
            return b != null ? buildBookFolderItem(b) : null;
        }
        if (mediaId.startsWith(CHAPTER_PREFIX)) {
            int[] parsed = parseChapterId(mediaId);
            if (parsed != null) {
                Book b = booksByIndex.get(parsed[0]);
                if (b != null && parsed[1] >= 1 && parsed[1] <= b.chapters) {
                    return buildChapterItem(b, parsed[1]);
                }
            }
        }
        return null;
    }

    /**
     * Resolves a selected mediaId into a full book playback queue starting at the chosen chapter
     * so playback advances automatically from chapter N to N+1 while driving.
     */
    @Nullable
    public ChapterPlaybackQueue buildQueueForMediaId(@NonNull String mediaId) {
        if (RECENT_ID.equals(mediaId) && lastPlayed != null) {
            Book b = booksByIndex.get(lastPlayed.bookIdx);
            if (b != null && lastPlayed.chapter >= 1 && lastPlayed.chapter <= b.chapters) {
                return new ChapterPlaybackQueue(buildChapterItems(b), lastPlayed.chapter - 1);
            }
        }
        if (mediaId.startsWith(CHAPTER_PREFIX)) {
            int[] parsed = parseChapterId(mediaId);
            if (parsed != null) {
                Book b = booksByIndex.get(parsed[0]);
                if (b != null && parsed[1] >= 1 && parsed[1] <= b.chapters) {
                    return new ChapterPlaybackQueue(buildChapterItems(b), parsed[1] - 1);
                }
            }
        }
        if (mediaId.startsWith(BOOK_PREFIX)) {
            Book b = parseBookFromId(mediaId);
            if (b != null) {
                return new ChapterPlaybackQueue(buildChapterItems(b), 0);
            }
        }
        if (PSALMS_ID.equals(mediaId)) {
            Book psalms = booksByIndex.get(18);
            if (psalms != null) {
                return new ChapterPlaybackQueue(buildChapterItems(psalms), 0);
            }
        }
        return null;
    }

    @NonNull
    public ChapterPlaybackQueue buildResumptionQueue() {
        if (lastPlayed != null) {
            ChapterPlaybackQueue q = buildQueueForMediaId(RECENT_ID);
            if (q != null && !q.items.isEmpty()) {
                return q;
            }
        }
        Book fallback = booksByIndex.get(18); // Psalms 1
        if (fallback == null && !books.isEmpty()) {
            fallback = books.get(0);
        }
        if (fallback == null) {
            return new ChapterPlaybackQueue(Collections.emptyList(), 0);
        }
        return new ChapterPlaybackQueue(buildChapterItems(fallback), 0);
    }

    /**
     * Accent-insensitive search supporting queries like "Salmos 23", "João 3", or "Gênesis".
     */
    @NonNull
    public List<MediaItem> search(@NonNull String rawQuery) {
        String trimmed = rawQuery.trim();
        if (trimmed.isEmpty()) {
            return Collections.emptyList();
        }
        String bookQuery = trimmed;
        Integer requestedChapter = null;
        Matcher m = SEARCH_CHAPTER_PATTERN.matcher(trimmed);
        if (m.matches()) {
            bookQuery = m.group(1).trim();
            try {
                requestedChapter = Integer.parseInt(m.group(2));
            } catch (NumberFormatException ignored) {
                requestedChapter = null;
            }
        }

        String normQuery = normalize(bookQuery);
        List<MediaItem> results = new ArrayList<>();
        for (Book b : books) {
            String normName = normalize(b.name);
            String normAbbrev = normalize(b.abbrev);
            if (normName.contains(normQuery) || normAbbrev.equals(normQuery)) {
                if (requestedChapter != null && requestedChapter >= 1 && requestedChapter <= b.chapters) {
                    results.add(buildChapterItem(b, requestedChapter));
                } else {
                    results.add(buildChapterItem(b, 1));
                }
            }
        }
        return results;
    }

    @NonNull
    public String resolveAudioUriString(@NonNull Book book, int chapter) {
        File local = findLocalAudioFile(book, chapter);
        if (local != null) {
            return Uri.fromFile(local).toString();
        }
        return buildCdnUrl(book.iso, chapter);
    }

    @NonNull
    public String buildCdnUrl(@NonNull String iso, int chapter) {
        String upperIso = iso.toUpperCase(Locale.ROOT);
        return cdnBase + upperIso + "/" + upperIso + "%20" + chapter + "." + ext;
    }

    @Nullable
    public File findLocalAudioFile(@NonNull Book book, int chapter) {
        if (filesDir == null) return null;
        File audioDir = new File(filesDir, AUDIO_DIR_NAME);
        if (!audioDir.isDirectory()) return null;

        String primaryId = buildTrackId(version, book.abbrev, chapter, narrator);
        File primary = findWithSupportedExt(audioDir, primaryId);
        if (primary != null) return primary;

        if (narrator != null && narrator.equals(defaultNarrator)) {
            String legacyId = buildTrackId(version, book.abbrev, chapter, null);
            return findWithSupportedExt(audioDir, legacyId);
        }
        return null;
    }

    @Nullable
    private File findWithSupportedExt(File audioDir, String id) {
        File preferred = new File(audioDir, idToFileName(id, ext));
        if (preferred.isFile()) return preferred;
        String altExt = "m4a".equals(ext) ? "mp3" : "m4a";
        File alt = new File(audioDir, idToFileName(id, altExt));
        if (alt.isFile()) return alt;
        return null;
    }

    /** Mirrors {@code idToFileName} in {@code src/app/storage/audio-storage.ts}. */
    @NonNull
    public static String idToFileName(@NonNull String id, @NonNull String ext) {
        StringBuilder sb = new StringBuilder(id.length() + ext.length() + 1);
        for (int i = 0; i < id.length(); ) {
            int cp = id.codePointAt(i);
            if ((cp >= 'A' && cp <= 'Z') || (cp >= 'a' && cp <= 'z') || (cp >= '0' && cp <= '9') || cp == '-') {
                sb.append((char) cp);
            } else {
                sb.append("_u").append(Integer.toHexString(cp)).append('_');
            }
            i += Character.charCount(cp);
        }
        sb.append('.').append(ext);
        return sb.toString();
    }

    @NonNull
    public static String buildTrackId(
            @NonNull String version,
            @NonNull String abbrev,
            int chapter,
            @Nullable String narrator
    ) {
        if (narrator != null && !narrator.isEmpty()) {
            return version + "-" + narrator + "-" + abbrev + "-" + chapter;
        }
        return version + "-" + abbrev + "-" + chapter;
    }

    private List<Book> getDownloadedBooks() {
        if (filesDir == null) return Collections.emptyList();
        File audioDir = new File(filesDir, AUDIO_DIR_NAME);
        if (!audioDir.isDirectory()) return Collections.emptyList();
        String[] names = audioDir.list();
        if (names == null || names.length == 0) return Collections.emptyList();

        List<Book> result = new ArrayList<>();
        for (Book b : books) {
            if (findLocalAudioFile(b, 1) != null) {
                result.add(b);
            } else {
                // Check prefix match in case chapter 1 wasn't downloaded but another chapter was.
                String prefix = idToFileName(buildTrackId(version, b.abbrev, 0, narrator), ext);
                prefix = prefix.substring(0, prefix.lastIndexOf("-0."));
                for (String n : names) {
                    if (n.startsWith(prefix + "-")) {
                        result.add(b);
                        break;
                    }
                }
            }
        }
        return result;
    }

    private int countTestament(boolean ot) {
        int count = 0;
        for (Book b : books) {
            if (b.isOldTestament == ot) count++;
        }
        return count;
    }

    private List<MediaItem> buildBookItems(boolean ot) {
        List<MediaItem> items = new ArrayList<>();
        for (Book b : books) {
            if (b.isOldTestament == ot) {
                items.add(buildBookFolderItem(b));
            }
        }
        return items;
    }

    private MediaItem buildBookFolderItem(Book book) {
        return buildBrowsableItem(
                BOOK_PREFIX + book.index,
                book.name,
                book.chapters == 1 ? "1 capítulo" : (book.chapters + " capítulos"),
                MediaMetadata.MEDIA_TYPE_ALBUM
        );
    }

    private List<MediaItem> buildChapterItems(Book book) {
        List<MediaItem> items = new ArrayList<>(book.chapters);
        for (int ch = 1; ch <= book.chapters; ch++) {
            items.add(buildChapterItem(book, ch));
        }
        return items;
    }

    private MediaItem buildChapterItem(Book book, int chapter) {
        String mediaId = CHAPTER_PREFIX + book.index + ":" + chapter;
        String title = book.name + " " + chapter;
        String uriStr = resolveAudioUriString(book, chapter);
        return buildPlayableChapterItem(mediaId, title, book.name, uriStr);
    }

    private MediaItem buildBrowsableItem(String id, String title, String subtitle, int mediaType) {
        MediaMetadata metadata = new MediaMetadata.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setIsBrowsable(true)
                .setIsPlayable(false)
                .setMediaType(mediaType)
                .build();
        return new MediaItem.Builder()
                .setMediaId(id)
                .setMediaMetadata(metadata)
                .build();
    }

    private MediaItem buildPlayableChapterItem(String id, String title, String albumTitle, String uriString) {
        MediaMetadata metadata = new MediaMetadata.Builder()
                .setTitle(title)
                .setArtist(ARTIST_NAME)
                .setAlbumTitle(albumTitle)
                .setIsBrowsable(false)
                .setIsPlayable(true)
                .setMediaType(MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER)
                .build();
        return new MediaItem.Builder()
                .setMediaId(id)
                .setUri(uriString)
                .setMediaMetadata(metadata)
                .build();
    }

    @Nullable
    private Book parseBookFromId(String id) {
        try {
            int idx = Integer.parseInt(id.substring(BOOK_PREFIX.length()));
            return booksByIndex.get(idx);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    @Nullable
    private static int[] parseChapterId(String id) {
        String rest = id.substring(CHAPTER_PREFIX.length());
        int colon = rest.indexOf(':');
        if (colon <= 0) return null;
        try {
            int bookIdx = Integer.parseInt(rest.substring(0, colon));
            int chapter = Integer.parseInt(rest.substring(colon + 1));
            return new int[]{bookIdx, chapter};
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static String normalize(String input) {
        String nfd = Normalizer.normalize(input, Normalizer.Form.NFD);
        return nfd.replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
                .toLowerCase(Locale.ROOT)
                .trim();
    }

    private static String readUtf8(File file) throws IOException {
        try (FileInputStream fis = new FileInputStream(file)) {
            byte[] bytes = fis.readAllBytes();
            return new String(bytes, StandardCharsets.UTF_8);
        }
    }

    private static List<Book> buildDefaultPortugueseBooks() {
        Object[][] raw = new Object[][]{
                {"GEN", "gn", "Gênesis", 50}, {"EXO", "ex", "Êxodo", 40}, {"LEV", "lv", "Levítico", 27},
                {"NUM", "nm", "Números", 36}, {"DEU", "dt", "Deuteronômio", 34}, {"JOS", "js", "Josué", 24},
                {"JDG", "jz", "Juízes", 21}, {"RUT", "rt", "Rute", 4}, {"1SA", "1sm", "1 Samuel", 31},
                {"2SA", "2sm", "2 Samuel", 24}, {"1KI", "1rs", "1 Reis", 22}, {"2KI", "2rs", "2 Reis", 25},
                {"1CH", "1cr", "1 Crônicas", 29}, {"2CH", "2cr", "2 Crônicas", 36}, {"EZR", "ed", "Esdras", 10},
                {"NEH", "ne", "Neemias", 13}, {"EST", "et", "Ester", 10}, {"JOB", "jó", "Jó", 42},
                {"PSA", "sl", "Salmos", 150}, {"PRO", "pv", "Provérbios", 31}, {"ECC", "ec", "Eclesiastes", 12},
                {"SNG", "ct", "Cantares", 8}, {"ISA", "is", "Isaías", 66}, {"JER", "jr", "Jeremias", 52},
                {"LAM", "lm", "Lamentações", 5}, {"EZK", "ez", "Ezequiel", 48}, {"DAN", "dn", "Daniel", 12},
                {"HOS", "os", "Oséias", 14}, {"JOL", "jl", "Joel", 3}, {"AMO", "am", "Amós", 9},
                {"OBA", "ob", "Obadias", 1}, {"JON", "jn", "Jonas", 4}, {"MIC", "mq", "Miquéias", 7},
                {"NAM", "na", "Naum", 3}, {"HAB", "hc", "Habacuque", 3}, {"ZEP", "sf", "Sofonias", 3},
                {"HAG", "ag", "Ageu", 2}, {"ZEC", "zc", "Zacarias", 14}, {"MAL", "ml", "Malaquias", 4},
                {"MAT", "mt", "Mateus", 28}, {"MRK", "mc", "Marcos", 16}, {"LUK", "lc", "Lucas", 24},
                {"JHN", "jo", "João", 21}, {"ACT", "at", "Atos", 28}, {"ROM", "rm", "Romanos", 16},
                {"1CO", "1co", "1 Coríntios", 16}, {"2CO", "2co", "2 Coríntios", 13}, {"GAL", "gl", "Gálatas", 6},
                {"EPH", "ef", "Efésios", 6}, {"PHP", "fp", "Filipenses", 4}, {"COL", "cl", "Colossenses", 4},
                {"1TH", "1ts", "1 Tessalonicenses", 5}, {"2TH", "2ts", "2 Tessalonicenses", 3},
                {"1TI", "1tm", "1 Timóteo", 6}, {"2TI", "2tm", "2 Timóteo", 4}, {"TIT", "tt", "Tito", 3},
                {"PHM", "fm", "Filemom", 1}, {"HEB", "hb", "Hebreus", 13}, {"JAS", "tg", "Tiago", 5},
                {"1PE", "1pe", "1 Pedro", 5}, {"2PE", "2pe", "2 Pedro", 3}, {"1JN", "1jo", "1 João", 5},
                {"2JN", "2jo", "2 João", 1}, {"3JN", "3jo", "3 João", 1}, {"JUD", "jd", "Judas", 1},
                {"REV", "ap", "Apocalipse", 22}
        };
        List<Book> list = new ArrayList<>(raw.length);
        for (int i = 0; i < raw.length; i++) {
            list.add(new Book(
                    i,
                    (String) raw[i][0],
                    (String) raw[i][1],
                    (String) raw[i][2],
                    (Integer) raw[i][3],
                    i < 39
            ));
        }
        return list;
    }
}
