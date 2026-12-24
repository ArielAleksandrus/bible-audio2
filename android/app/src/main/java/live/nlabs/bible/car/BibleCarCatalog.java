package live.nlabs.bible.car;

import android.content.Context;
import android.net.Uri;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Provides the browsable Bible catalog for Android Auto ({@link BibleCarMediaService}).
 *
 * <p>Reads {@code car-catalog.json} written by the Angular app (in {@code Context.getFilesDir()})
 * so the car screen always matches the user's selected language, version, narrator and last-played
 * chapter. Falls back to the bundled 66-book Portuguese OTB catalog if the app has not synced yet.
 *
 * <p>Audio URIs resolve offline-first from {@code <filesDir>/audios/} before falling back to the
 * R2 CDN.
 */
public final class BibleCarCatalog {

    public static final String ROOT_ID = "root";
    public static final String PLANS_ID = "plans";
    public static final String HOME_ID = "home";
    public static final String RECENT_ID = "recent";
    public static final String DOWNLOADED_ID = "downloaded";
    public static final String PSALMS_ID = "psalms";
    public static final String OT_ID = "ot";
    public static final String NT_ID = "nt";
    public static final String BOOK_PREFIX = "book:";
    public static final String CHAPTER_PREFIX = "chapter:";
    /** plan:{planId}: a reading plan's days. The plan's id always comes last, as it is free text. */
    public static final String PLAN_PREFIX = "plan:";
    /** planday:{day}:{planId}: plays the plan from that day on. */
    public static final String PLAN_DAY_PREFIX = "planday:";
    /** planitem:{startDay}:{day}:{portion}:{planId}: a chapter queued from a plan. */
    public static final String PLAN_ITEM_PREFIX = "planitem:";
    /** Days queued after the chosen one (PLAN_QUEUE_DAYS in car-catalog-sync.service.ts). */
    static final int PLAN_QUEUE_DAYS = 7;
    /** The last chapter heard, by who wrote it: this side, in the car, and the app (src/app/utils/car-last.ts). */
    public static final String LAST_FILE_NAME = "car-last.json";
    public static final String LAST_APP_FILE_NAME = "car-last-app.json";
    /** Plan chapters heard in the car, one file each, until the app marks them in the plan. */
    public static final String HEARD_DIR_NAME = "car-heard";

    public static final String CATALOG_FILE_NAME = "car-catalog.json";
    public static final String AUDIO_DIR_NAME = "audios";
    public static final String DEFAULT_CDN_BASE =
            "https://pub-7db5ca77d7e14ca79a36013b9fc40870.r2.dev/audios/pt/OTB/";
    public static final String ARTIST_NAME = "Bíblia Narrada";

    private static final Pattern SEARCH_CHAPTER_PATTERN = Pattern.compile(
            "^(.+?)\\s*(?:cap[ií]tulo|chapter|第)?\\s*(\\d+)\\s*(?:章|篇|編)?\\s*$",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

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
        /** The reading plan it was heard from, and the day; null when it was the book. */
        @Nullable
        public final String planId;
        public final int day;
        public final long positionMs;
        /** ms since epoch; 0 when unknown. */
        public final long at;

        public LastPlayed(int bookIdx, int chapter, String title, @Nullable String planId, int day,
                          long positionMs, long at) {
            this.bookIdx = bookIdx;
            this.chapter = chapter;
            this.title = title;
            this.planId = planId;
            this.day = day;
            this.positionMs = Math.max(0L, positionMs);
            this.at = at;
        }
    }

    public static final class Portion {
        public final int bookIdx;
        public final int chapter;
        public final boolean heard;

        Portion(int bookIdx, int chapter, boolean heard) {
            this.bookIdx = bookIdx;
            this.chapter = chapter;
            this.heard = heard;
        }
    }

    public static final class PlanDay {
        public final int day;
        public final List<Portion> portions;

        PlanDay(int day, List<Portion> portions) {
            this.day = day;
            this.portions = portions;
        }

        boolean isHeard() {
            return firstPending() < 0;
        }

        int indexOf(int bookIdx, int chapter) {
            for (int i = 0; i < portions.size(); i++) {
                if (portions.get(i).bookIdx == bookIdx && portions.get(i).chapter == chapter) return i;
            }
            return -1;
        }

        /** The first chapter not heard yet, or -1. */
        int firstPending() {
            for (int i = 0; i < portions.size(); i++) {
                if (!portions.get(i).heard) return i;
            }
            return -1;
        }
    }

    public static final class ReadingPlan {
        public final String id;
        public final String title;
        public final boolean started;
        public final List<PlanDay> days;

        ReadingPlan(String id, String title, boolean started, List<PlanDay> days) {
            this.id = id;
            this.title = title;
            this.started = started;
            this.days = days;
        }

        /** Where the listener is: the first day with something left to hear; null when all was heard. */
        @Nullable
        PlanDay currentDay() {
            for (PlanDay d : days) {
                if (!d.isHeard()) return d;
            }
            return null;
        }

        int indexOfDay(int day) {
            for (int i = 0; i < days.size(); i++) {
                if (days.get(i).day == day) return i;
            }
            return -1;
        }
    }

    public static final class ChapterPlaybackQueue {
        public final List<MediaItem> items;
        public final int startIndex;
        /** Where in the first chapter to start: only when going on from the last one heard. */
        public final long startPositionMs;

        public ChapterPlaybackQueue(List<MediaItem> items, int startIndex) {
            this(items, startIndex, 0L);
        }

        ChapterPlaybackQueue(List<MediaItem> items, int startIndex, long startPositionMs) {
            this.items = items;
            this.startIndex = startIndex;
            this.startPositionMs = startPositionMs;
        }
    }

    /** The car screen's own texts, in the language of the Bible in use (src/app/data/car-labels.ts). */
    public static final class Labels {
        public final String resume;
        public final String downloaded;
        public final String offline;
        public final String oldTestament;
        public final String newTestament;
        public final String oneChapter;
        public final String chapters;
        public final String books;
        public final String home;
        public final String plans;
        public final String day;
        public final String dayOf;
        public final String days;

        Labels(@Nullable JSONObject o) {
            resume = text(o, "resume", "Continuar");
            downloaded = text(o, "downloaded", "Baixados");
            offline = text(o, "offline", "Disponíveis sem internet");
            oldTestament = text(o, "oldTestament", "Antigo Testamento");
            newTestament = text(o, "newTestament", "Novo Testamento");
            oneChapter = text(o, "oneChapter", "1 capítulo");
            chapters = text(o, "chapters", "{n} capítulos");
            books = text(o, "books", "{n} livros");
            home = text(o, "home", "Início");
            plans = text(o, "plans", "Planos");
            day = text(o, "day", "Dia {n}");
            dayOf = text(o, "dayOf", "Dia {n} de {t}");
            days = text(o, "days", "{n} dias");
        }

        private static String text(@Nullable JSONObject o, String key, String fallback) {
            String value = o == null ? "" : o.optString(key, "");
            return value.isEmpty() ? fallback : value;
        }

        String chapterCount(int n) {
            return n == 1 ? oneChapter : chapters.replace("{n}", String.valueOf(n));
        }

        String dayName(int n) {
            return day.replace("{n}", String.valueOf(n));
        }

        String dayOfTotal(int n, int total) {
            return dayOf.replace("{n}", String.valueOf(n)).replace("{t}", String.valueOf(total));
        }

        String dayCount(int n) {
            return days.replace("{n}", String.valueOf(n));
        }

        String bookCount(int n) {
            return books.replace("{n}", String.valueOf(n));
        }
    }

    private final File filesDir;
    private final Labels labels;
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
    private final List<ReadingPlan> plans;

    public BibleCarCatalog(
            @Nullable File filesDir,
            String version,
            String versionLabel,
            @Nullable String narrator,
            @Nullable String defaultNarrator,
            String ext,
            String cdnBase,
            @Nullable LastPlayed lastPlayed,
            List<Book> books,
            Labels labels,
            List<ReadingPlan> plans
    ) {
        this.plans = Collections.unmodifiableList(new ArrayList<>(plans));
        this.labels = labels;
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
                    // Fall back to the bundled Portuguese OTB catalog.
                }
            }
        }
        return defaultCatalog(filesDir);
    }

    @Nullable
    public static BibleCarCatalog parseJson(@NonNull String json, @Nullable File filesDir) {
        try {
            JSONObject obj = new JSONObject(json);
            String version = obj.optString("version", "otb");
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
                        null,
                        0,
                        0L,
                        0L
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
            last = latestHeard(filesDir, last, parsedBooks);
            return new BibleCarCatalog(filesDir, version, versionLabel, narrator, defaultNarrator, ext, cdnBase, last, parsedBooks,
                    new Labels(obj.optJSONObject("labels")), parsePlans(obj.optJSONArray("plans"), readHeard(filesDir)));
        } catch (Exception e) {
            return null;
        }
    }

    @NonNull
    public static BibleCarCatalog defaultCatalog(@Nullable File filesDir) {
        List<Book> books = buildDefaultPortugueseBooks();
        return new BibleCarCatalog(
                filesDir,
                "otb",
                "Português - OTB",
                null,
                null,
                "mp3",
                DEFAULT_CDN_BASE,
                latestHeard(filesDir, null, books),
                books,
                new Labels(null),
                Collections.emptyList()
        );
    }

    /** The latest of the last chapters heard, in the car or in the app, that the voice in use has. */
    @Nullable
    private static LastPlayed latestHeard(@Nullable File filesDir, @Nullable LastPlayed synced, List<Book> books) {
        LastPlayed latest = synced;
        for (String name : new String[]{LAST_APP_FILE_NAME, LAST_FILE_NAME}) {
            File file = filesDir == null ? null : new File(filesDir, name);
            if (file == null || !file.isFile()) continue;
            try {
                JSONObject o = new JSONObject(readUtf8(file));
                String planId = o.optString("planId", "");
                LastPlayed last = new LastPlayed(o.getInt("bookIdx"), o.getInt("chapter"), "",
                        planId.isEmpty() ? null : planId, o.optInt("day", 0), o.optLong("positionMs", 0L), o.getLong("at"));
                if (latest != null && last.at < latest.at) continue;
                for (Book b : books) {
                    if (b.index == last.bookIdx && last.chapter >= 1 && last.chapter <= b.chapters) latest = last;
                }
            } catch (Exception ignored) {
                // Being written by the app: the other ones do.
            }
        }
        return latest;
    }

    /**
     * What a queued chapter is, to be remembered as the last one heard.
     *
     * @param mediaId {@link #CHAPTER_PREFIX} or {@link #PLAN_ITEM_PREFIX}; null when it is neither
     */
    @Nullable
    public LastPlayed describe(@NonNull String mediaId) {
        if (mediaId.startsWith(CHAPTER_PREFIX)) {
            int[] parsed = parseChapterId(mediaId);
            return parsed == null ? null : new LastPlayed(parsed[0], parsed[1], "", null, 0, 0L, 0L);
        }
        if (!mediaId.startsWith(PLAN_ITEM_PREFIX)) return null;
        String[] parts = mediaId.substring(PLAN_ITEM_PREFIX.length()).split(":", 4);
        Portion portion = parts.length < 4 ? null : findPortion(parts);
        return portion == null ? null
                : new LastPlayed(portion.bookIdx, portion.chapter, "", parts[3], Integer.parseInt(parts[1]), 0L, 0L);
    }

    /** Remembers the last chapter heard in the car, for "Continue" and the play button. */
    public static boolean writeLast(@NonNull File filesDir, @NonNull LastPlayed last, long positionMs, long nowMs) {
        try {
            JSONObject json = new JSONObject()
                    .put("bookIdx", last.bookIdx)
                    .put("chapter", last.chapter)
                    .put("positionMs", Math.max(0L, positionMs))
                    .put("at", nowMs);
            if (last.planId != null) json.put("planId", last.planId).put("day", last.day);
            return writeWhole(filesDir, LAST_FILE_NAME, json);
        } catch (Exception e) {
            return false;
        }
    }

    /** Written apart, flushed to the disk and renamed: nobody ever reads half a file. */
    private static boolean writeWhole(File dir, String name, JSONObject json) throws IOException {
        File partial = new File(dir, name + ".tmp");
        try (FileOutputStream out = new FileOutputStream(partial)) {
            out.write(json.toString().getBytes(StandardCharsets.UTF_8));
            // On disk before the rename: a phone turned off in the car never leaves an empty file.
            out.getFD().sync();
        }
        if (partial.renameTo(new File(dir, name))) return true;
        //noinspection ResultOfMethodCallIgnored
        partial.delete();
        return false;
    }

    /** @param parts {startDay}, {day}, {portion}, {planId} */
    @Nullable
    private Portion findPortion(String[] parts) {
        try {
            ReadingPlan plan = findPlan(parts[3]);
            int at = plan == null ? -1 : plan.indexOfDay(Integer.parseInt(parts[1]));
            if (at < 0) return null;
            List<Portion> portions = plan.days.get(at).portions;
            int i = Integer.parseInt(parts[2]);
            return i >= 0 && i < portions.size() ? portions.get(i) : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** {@code heard}: what was heard in the car and the app has not marked in the plans yet. */
    private static List<ReadingPlan> parsePlans(@Nullable JSONArray arr, Set<String> heard) {
        List<ReadingPlan> plans = new ArrayList<>();
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject p = arr.optJSONObject(i);
            JSONArray rawDays = p == null ? null : p.optJSONArray("days");
            String id = p == null ? "" : p.optString("id", "");
            if (rawDays == null || id.isEmpty()) continue;
            boolean started = p.optBoolean("started", false);
            List<PlanDay> days = new ArrayList<>(rawDays.length());
            for (int d = 0; d < rawDays.length(); d++) {
                JSONObject rawDay = rawDays.optJSONObject(d);
                JSONArray rawPortions = rawDay == null ? null : rawDay.optJSONArray("portions");
                if (rawPortions == null || rawPortions.length() == 0) continue;
                int day = rawDay.optInt("day", d + 1);
                List<Portion> portions = new ArrayList<>(rawPortions.length());
                for (int j = 0; j < rawPortions.length(); j++) {
                    JSONArray raw = rawPortions.optJSONArray(j);
                    if (raw == null) continue;
                    int bookIdx = raw.optInt(0, -1);
                    int chapter = raw.optInt(1, 0);
                    boolean inCar = heard.contains(heardKey(id, day, bookIdx, chapter));
                    started |= inCar;
                    portions.add(new Portion(bookIdx, chapter, inCar || raw.optInt(2, 0) == 1));
                }
                days.add(new PlanDay(day, Collections.unmodifiableList(portions)));
            }
            if (!days.isEmpty()) {
                plans.add(new ReadingPlan(id, p.optString("title", id), started, Collections.unmodifiableList(days)));
            }
        }
        return plans;
    }

    private static String heardKey(String planId, int day, int bookIdx, int chapter) {
        return day + ":" + bookIdx + ":" + chapter + ":" + planId;
    }

    private static Set<String> readHeard(@Nullable File filesDir) {
        Set<String> heard = new HashSet<>();
        File[] files = filesDir == null ? null : new File(filesDir, HEARD_DIR_NAME).listFiles();
        if (files == null) return heard;
        for (File file : files) {
            if (!file.getName().endsWith(".json")) continue;
            try {
                JSONObject o = new JSONObject(readUtf8(file));
                heard.add(heardKey(o.getString("planId"), o.getInt("day"), o.getInt("bookIdx"), o.getInt("chapter")));
            } catch (Exception ignored) {
                // The app just collected it.
            }
        }
        return heard;
    }

    /**
     * Keeps, for the app to mark in the plan, a plan chapter that played to its end
     * ({@code collectHeard} in car-catalog-sync.service.ts). The app may be closed.
     *
     * @param itemPath what follows {@link #PLAN_ITEM_PREFIX}: {startDay}:{day}:{portion}:{planId}
     * @return the plan's id, or null when nothing was written
     */
    @Nullable
    public String writeHeard(@NonNull String itemPath, long nowMs) {
        String[] parts = itemPath.split(":", 4);
        if (filesDir == null || parts.length < 4) return null;
        try {
            Portion portion = findPortion(parts);
            if (portion == null) return null;
            int day = Integer.parseInt(parts[1]);
            JSONObject json = new JSONObject()
                    .put("planId", parts[3])
                    .put("day", day)
                    .put("bookIdx", portion.bookIdx)
                    .put("chapter", portion.chapter)
                    .put("at", nowMs);
            File dir = new File(filesDir, HEARD_DIR_NAME);
            if (!dir.isDirectory() && !dir.mkdirs()) return null;
            // The app only reads *.json.
            return writeWhole(dir, nowMs + "-" + day + "-" + Integer.parseInt(parts[2]) + ".json", json) ? parts[3] : null;
        } catch (Exception e) {
            return null;
        }
    }

    @Nullable
    private ReadingPlan findPlan(String id) {
        for (ReadingPlan p : plans) {
            if (p.id.equals(id)) return p;
        }
        return null;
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
            // These are the tabs, and Android Auto shows four at most.
            List<MediaItem> roots = new ArrayList<>();
            if (!plans.isEmpty()) {
                roots.add(buildBrowsableItem(
                        PLANS_ID, labels.plans, null, MediaMetadata.MEDIA_TYPE_FOLDER_PLAYLISTS));
            }
            roots.add(buildBrowsableItem(HOME_ID, labels.home, null, MediaMetadata.MEDIA_TYPE_FOLDER_MIXED));
            roots.add(buildBrowsableItem(
                    OT_ID,
                    labels.oldTestament,
                    labels.bookCount(countTestament(true)),
                    MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
            ));
            roots.add(buildBrowsableItem(
                    NT_ID,
                    labels.newTestament,
                    labels.bookCount(countTestament(false)),
                    MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
            ));
            return roots;
        }

        if (PLANS_ID.equals(parentId)) {
            List<MediaItem> items = new ArrayList<>();
            for (ReadingPlan p : plans) items.add(buildPlanItem(p));
            return items;
        }

        if (parentId.startsWith(PLAN_PREFIX)) {
            ReadingPlan plan = findPlan(parentId.substring(PLAN_PREFIX.length()));
            return plan != null ? buildPlanDayItems(plan) : Collections.emptyList();
        }

        if (HOME_ID.equals(parentId)) {
            List<MediaItem> roots = new ArrayList<>();
            MediaItem recent = buildRecentItem();
            if (recent != null) roots.add(recent);
            if (!getDownloadedBooks().isEmpty()) {
                roots.add(buildBrowsableItem(
                        DOWNLOADED_ID,
                        labels.downloaded,
                        labels.offline,
                        MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
                ));
            }
            Book psalms = booksByIndex.get(18);
            if (psalms != null) {
                roots.add(buildBrowsableItem(
                        PSALMS_ID,
                        psalms.name,
                        labels.chapterCount(psalms.chapters),
                        MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
                ));
            }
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
        if (RECENT_ID.equals(mediaId)) {
            ChapterPlaybackQueue queue = buildRecentQueue();
            return queue != null ? queue.items.get(queue.startIndex) : null;
        }
        if (PSALMS_ID.equals(mediaId)) {
            Book psalms = booksByIndex.get(18);
            return psalms != null ? buildBookFolderItem(psalms) : null;
        }
        if (mediaId.startsWith(PLAN_PREFIX)) {
            ReadingPlan plan = findPlan(mediaId.substring(PLAN_PREFIX.length()));
            return plan != null ? buildPlanItem(plan) : null;
        }
        if (mediaId.startsWith(PLAN_DAY_PREFIX)) {
            ChapterPlaybackQueue queue = buildPlanQueue(mediaId.substring(PLAN_DAY_PREFIX.length()));
            return queue != null ? queue.items.get(queue.startIndex) : null;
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
        if (mediaId.startsWith(PLAN_DAY_PREFIX)) {
            return buildPlanQueue(mediaId.substring(PLAN_DAY_PREFIX.length()));
        }
        if (mediaId.startsWith(PLAN_PREFIX)) {
            ReadingPlan plan = findPlan(mediaId.substring(PLAN_PREFIX.length()));
            if (plan == null) return null;
            PlanDay current = plan.currentDay();
            return buildPlanQueue((current != null ? current : plan.days.get(0)).day + ":" + plan.id);
        }
        if (RECENT_ID.equals(mediaId)) {
            return buildRecentQueue();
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

    /**
     * Goes on from the last chapter heard, at the same point: in its plan, when it came from one,
     * so that it counts there; otherwise in its book.
     */
    @Nullable
    private ChapterPlaybackQueue buildRecentQueue() {
        if (lastPlayed == null) return null;
        ReadingPlan plan = lastPlayed.planId == null ? null : findPlan(lastPlayed.planId);
        int at = plan == null ? -1 : plan.indexOfDay(lastPlayed.day);
        if (at >= 0) {
            PlanDay day = plan.days.get(at);
            int portion = day.indexOf(lastPlayed.bookIdx, lastPlayed.chapter);
            if (portion >= 0) {
                PlanDay current = plan.currentDay();
                // Heard to the end (here, on the phone or on another device): on to what is left.
                ChapterPlaybackQueue queue = day.portions.get(portion).heard && current != null
                        ? buildPlanQueue(plan, plan.indexOfDay(current.day), current.firstPending(), 0L)
                        : buildPlanQueue(plan, at, portion, lastPlayed.positionMs);
                if (queue != null) return queue;
            }
        }
        Book b = booksByIndex.get(lastPlayed.bookIdx);
        if (b == null || lastPlayed.chapter < 1 || lastPlayed.chapter > b.chapters) return null;
        return new ChapterPlaybackQueue(buildChapterItems(b), lastPlayed.chapter - 1, lastPlayed.positionMs);
    }

    /** "Continue": the chapter it starts at and, in a plan, the plan and the day. */
    @Nullable
    private MediaItem buildRecentItem() {
        ChapterPlaybackQueue queue = buildRecentQueue();
        if (queue == null) return null;
        MediaItem first = queue.items.get(queue.startIndex);
        LastPlayed next = describe(first.mediaId);
        String from = String.valueOf(first.mediaMetadata.albumTitle);
        if (next != null && next.planId != null) from += " · " + labels.dayName(next.day);
        return first.buildUpon()
                .setMediaId(RECENT_ID)
                .setMediaMetadata(first.mediaMetadata.buildUpon()
                        .setTitle(labels.resume + ": " + first.mediaMetadata.title)
                        .setSubtitle(from)
                        .setArtist(from)
                        .build())
                .build();
    }

    @NonNull
    public ChapterPlaybackQueue buildResumptionQueue() {
        ChapterPlaybackQueue recent = buildRecentQueue();
        if (recent != null) return recent;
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
        // The book called exactly that comes first: "Jó" must not open Josué,
        // nor "João" open 1 João.
        List<MediaItem> results = new ArrayList<>();
        List<MediaItem> partial = new ArrayList<>();
        for (Book b : books) {
            String normName = normalize(b.name);
            String normAbbrev = normalize(b.abbrev);
            if (normName.contains(normQuery) || normAbbrev.equals(normQuery)) {
                boolean valid = requestedChapter != null && requestedChapter >= 1 && requestedChapter <= b.chapters;
                MediaItem item = buildChapterItem(b, valid ? requestedChapter : 1);
                (normName.equals(normQuery) ? results : partial).add(item);
            }
        }
        results.addAll(partial);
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
                labels.chapterCount(book.chapters),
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

    private MediaItem buildPlanItem(ReadingPlan plan) {
        PlanDay current = plan.currentDay();
        String subtitle = plan.started && current != null
                ? labels.dayOfTotal(current.day, plan.days.size())
                : labels.dayCount(plan.days.size());
        return buildBrowsableItem(PLAN_PREFIX + plan.id, plan.title, subtitle, MediaMetadata.MEDIA_TYPE_PLAYLIST);
    }

    /** The day the listener is on, ready to play, and then every day of the plan. */
    private List<MediaItem> buildPlanDayItems(ReadingPlan plan) {
        List<MediaItem> items = new ArrayList<>(plan.days.size() + 1);
        PlanDay current = plan.currentDay();
        if (plan.started && current != null) {
            items.add(buildPlanDayItem(plan, current, labels.resume + ": " + labels.dayName(current.day)));
        }
        for (PlanDay d : plan.days) {
            items.add(buildPlanDayItem(plan, d, (d.isHeard() ? "✓ " : "") + labels.dayName(d.day)));
        }
        return items;
    }

    private MediaItem buildPlanDayItem(ReadingPlan plan, PlanDay day, String title) {
        StringBuilder chapters = new StringBuilder();
        for (Portion p : day.portions) {
            Book b = booksByIndex.get(p.bookIdx);
            if (b == null) continue;
            if (chapters.length() > 0) chapters.append(", ");
            chapters.append(b.name).append(' ').append(p.chapter);
        }
        MediaMetadata metadata = new MediaMetadata.Builder()
                .setTitle(title)
                .setSubtitle(chapters)
                .setArtist(chapters)
                .setAlbumTitle(plan.title)
                .setIsBrowsable(false)
                .setIsPlayable(true)
                .setMediaType(MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER)
                .build();
        return new MediaItem.Builder()
                .setMediaId(PLAN_DAY_PREFIX + day.day + ":" + plan.id)
                .setMediaMetadata(metadata)
                .build();
    }

    /**
     * The plan from a day on, starting at the day's first chapter not heard yet (at its first one
     * when all were), as the Plans page does; from the same point, if it was the last one heard.
     *
     * @param dayPath {day}:{planId}
     */
    @Nullable
    private ChapterPlaybackQueue buildPlanQueue(String dayPath) {
        int colon = dayPath.indexOf(':');
        if (colon <= 0) return null;
        ReadingPlan plan = findPlan(dayPath.substring(colon + 1));
        int from;
        try {
            from = plan == null ? -1 : plan.indexOfDay(Integer.parseInt(dayPath.substring(0, colon)));
        } catch (NumberFormatException e) {
            return null;
        }
        if (from < 0) return null;
        PlanDay day = plan.days.get(from);
        int pending = day.firstPending();
        // Stopped in the middle of this very chapter: from the same point.
        boolean wasHere = pending >= 0 && lastPlayed != null && plan.id.equals(lastPlayed.planId)
                && lastPlayed.day == day.day
                && day.indexOf(lastPlayed.bookIdx, lastPlayed.chapter) == pending;
        return buildPlanQueue(plan, from, Math.max(0, pending), wasHere ? lastPlayed.positionMs : 0L);
    }

    /** @param from the day's index; {@code portion}: the chapter of that day to start at */
    @Nullable
    private ChapterPlaybackQueue buildPlanQueue(ReadingPlan plan, int from, int portion, long positionMs) {
        PlanDay first = plan.days.get(from);
        List<MediaItem> items = new ArrayList<>();
        int startIndex = 0;
        int to = Math.min(plan.days.size(), from + 1 + PLAN_QUEUE_DAYS);
        for (int d = from; d < to; d++) {
            PlanDay day = plan.days.get(d);
            for (int i = 0; i < day.portions.size(); i++) {
                Portion p = day.portions.get(i);
                Book b = booksByIndex.get(p.bookIdx);
                // Not narrated yet by the voice in use.
                if (b == null || p.chapter < 1 || p.chapter > b.chapters) continue;
                if (d == from && i < portion) startIndex++;
                items.add(buildPlayableChapterItem(
                        PLAN_ITEM_PREFIX + first.day + ":" + day.day + ":" + i + ":" + plan.id,
                        b.name + " " + p.chapter,
                        plan.title,
                        resolveAudioUriString(b, p.chapter)));
            }
        }
        if (items.isEmpty()) return null;
        return new ChapterPlaybackQueue(items, Math.min(startIndex, items.size() - 1), positionMs);
    }

    private MediaItem buildChapterItem(Book book, int chapter) {
        String mediaId = CHAPTER_PREFIX + book.index + ":" + chapter;
        String title = book.name + " " + chapter;
        String uriStr = resolveAudioUriString(book, chapter);
        return buildPlayableChapterItem(mediaId, title, book.name, uriStr);
    }

    private MediaItem buildBrowsableItem(String id, String title, @Nullable String subtitle, int mediaType) {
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
            // Not InputStream.readAllBytes(): it only exists from Android 13 on.
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = fis.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static List<Book> buildDefaultPortugueseBooks() {
        Object[][] raw = new Object[][]{
                {"GEN", "Gn", "Gênesis", 50}, {"EXO", "Êx", "Êxodo", 40}, {"LEV", "Lv", "Levítico", 27},
                {"NUM", "Nm", "Números", 36}, {"DEU", "Dt", "Deuteronômio", 34}, {"JOS", "Js", "Josué", 24},
                {"JDG", "Jz", "Juízes", 21}, {"RUT", "Rt", "Rute", 4}, {"1SA", "1Sm", "1 Samuel", 31},
                {"2SA", "2Sm", "2 Samuel", 24}, {"1KI", "1Rs", "1 Reis", 22}, {"2KI", "2Rs", "2 Reis", 25},
                {"1CH", "1Cr", "1 Crônicas", 29}, {"2CH", "2Cr", "2 Crônicas", 36}, {"EZR", "Ed", "Esdras", 10},
                {"NEH", "Ne", "Neemias", 13}, {"EST", "Et", "Ester", 10}, {"JOB", "Jó", "Jó", 42},
                {"PSA", "Sl", "Salmos", 150}, {"PRO", "Pv", "Provérbios", 31}, {"ECC", "Ec", "Eclesiastes", 12},
                {"SNG", "Ct", "Cânticos", 8}, {"ISA", "Is", "Isaías", 66}, {"JER", "Jr", "Jeremias", 52},
                {"LAM", "Lm", "Lamentações", 5}, {"EZK", "Ez", "Ezequiel", 48}, {"DAN", "Dn", "Daniel", 12},
                {"HOS", "Os", "Oséias", 14}, {"JOL", "Jl", "Joel", 3}, {"AMO", "Am", "Amós", 9},
                {"OBA", "Ob", "Obadias", 1}, {"JON", "Jn", "Jonas", 4}, {"MIC", "Mq", "Miquéias", 7},
                {"NAM", "Na", "Naum", 3}, {"HAB", "Hc", "Habacuque", 3}, {"ZEP", "Sf", "Sofonias", 3},
                {"HAG", "Ag", "Ageu", 2}, {"ZEC", "Zc", "Zacarias", 14}, {"MAL", "Ml", "Malaquias", 4},
                {"MAT", "Mt", "Mateus", 28}, {"MRK", "Mc", "Marcos", 16}, {"LUK", "Lc", "Lucas", 24},
                {"JHN", "Jo", "João", 21}, {"ACT", "At", "Atos", 28}, {"ROM", "Rm", "Romanos", 16},
                {"1CO", "1Co", "1 Coríntios", 16}, {"2CO", "2Co", "2 Coríntios", 13}, {"GAL", "Gl", "Gálatas", 6},
                {"EPH", "Ef", "Efésios", 6}, {"PHP", "Fp", "Filipenses", 4}, {"COL", "Cl", "Colossenses", 4},
                {"1TH", "1Ts", "1 Tessalonicenses", 5}, {"2TH", "2Ts", "2 Tessalonicenses", 3},
                {"1TI", "1Tm", "1 Timóteo", 6}, {"2TI", "2Tm", "2 Timóteo", 4}, {"TIT", "Tt", "Tito", 3},
                {"PHM", "Fm", "Filemom", 1}, {"HEB", "Hb", "Hebreus", 13}, {"JAS", "Tg", "Tiago", 5},
                {"1PE", "1Pe", "1 Pedro", 5}, {"2PE", "2Pe", "2 Pedro", 3}, {"1JN", "1Jo", "1 João", 5},
                {"2JN", "2Jo", "2 João", 1}, {"3JN", "3Jo", "3 João", 1}, {"JUD", "Jd", "Judas", 1},
                {"REV", "Ap", "Apocalipse", 22}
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
