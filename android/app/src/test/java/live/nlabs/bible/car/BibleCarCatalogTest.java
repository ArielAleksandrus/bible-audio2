package live.nlabs.bible.car;

import androidx.media3.common.MediaItem;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

public class BibleCarCatalogTest {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    @Test
    public void defaultCatalogHasAll66BooksAnd1189Chapters() {
        BibleCarCatalog catalog = BibleCarCatalog.defaultCatalog(null);
        assertEquals(66, catalog.getBooks().size());

        int totalChapters = 0;
        int otCount = 0;
        int ntCount = 0;
        for (BibleCarCatalog.Book b : catalog.getBooks()) {
            totalChapters += b.chapters;
            if (b.isOldTestament) otCount++;
            else ntCount++;
        }
        assertEquals(39, otCount);
        assertEquals(27, ntCount);
        assertEquals(1189, totalChapters);
    }

    @Test
    public void rootAndBookBrowseHierarchyReturnsExpectedItems() {
        BibleCarCatalog catalog = BibleCarCatalog.defaultCatalog(null);
        List<MediaItem> rootChildren = catalog.getChildren(BibleCarCatalog.ROOT_ID);
        assertEquals(3, rootChildren.size()); // Início, Antigo Testamento, Novo Testamento
        assertEquals(BibleCarCatalog.PSALMS_ID,
                catalog.getChildren(BibleCarCatalog.HOME_ID).get(0).mediaId);
        assertEquals(BibleCarCatalog.HOME_ID, rootChildren.get(0).mediaId);
        assertEquals(BibleCarCatalog.OT_ID, rootChildren.get(1).mediaId);
        assertEquals(BibleCarCatalog.NT_ID, rootChildren.get(2).mediaId);

        List<MediaItem> otBooks = catalog.getChildren(BibleCarCatalog.OT_ID);
        assertEquals(39, otBooks.size());
        assertEquals("Gênesis", otBooks.get(0).mediaMetadata.title);

        List<MediaItem> ntBooks = catalog.getChildren(BibleCarCatalog.NT_ID);
        assertEquals(27, ntBooks.size());
        assertEquals("Mateus", ntBooks.get(0).mediaMetadata.title);

        List<MediaItem> psalmsChapters = catalog.getChildren(BibleCarCatalog.PSALMS_ID);
        assertEquals(150, psalmsChapters.size());
        assertEquals("chapter:18:23", psalmsChapters.get(22).mediaId);
        assertEquals("Salmos 23", psalmsChapters.get(22).mediaMetadata.title);
    }

    @Test
    public void buildQueueStartsAtChosenChapterAndQueuesWholeBook() {
        BibleCarCatalog catalog = BibleCarCatalog.defaultCatalog(null);
        BibleCarCatalog.ChapterPlaybackQueue queue = catalog.buildQueueForMediaId("chapter:18:23");
        assertNotNull(queue);
        assertEquals(150, queue.items.size());
        assertEquals(22, queue.startIndex);
        assertEquals("Salmos 23", queue.items.get(queue.startIndex).mediaMetadata.title);
    }

    @Test
    public void searchSupportsAccentsAndChapterNumbers() {
        BibleCarCatalog catalog = BibleCarCatalog.defaultCatalog(null);

        List<MediaItem> res = catalog.search("Joao 3");
        assertFalse(res.isEmpty());
        assertEquals("chapter:42:3", res.get(0).mediaId);
        assertEquals("João 3", res.get(0).mediaMetadata.title);

        List<MediaItem> genesis = catalog.search("genesis");
        assertEquals(1, genesis.size());
        assertEquals("chapter:0:1", genesis.get(0).mediaId);
    }

    @Test
    public void searchPutsTheExactBookFirst() {
        BibleCarCatalog catalog = BibleCarCatalog.defaultCatalog(null);
        assertEquals("chapter:17:3", catalog.search("Jó 3").get(0).mediaId);
        assertEquals("chapter:42:1", catalog.search("João").get(0).mediaId);
        assertEquals("chapter:61:4", catalog.search("1 João 4").get(0).mediaId);
        assertEquals("chapter:18:23", catalog.search("Salmo capítulo 23").get(0).mediaId);
    }

    @Test
    public void bundledCatalogPointsAtAudioThatExists() {
        BibleCarCatalog catalog = BibleCarCatalog.defaultCatalog(null);
        assertTrue(catalog.buildCdnUrl("PSA", 23).endsWith("/audios/pt/OTB/PSA/PSA%2023.mp3"));
    }

    @Test
    public void carTextsFollowTheSyncedLanguage() {
        BibleCarCatalog catalog = BibleCarCatalog.parseJson("{\"version\":\"otb\","
                + "\"labels\":{\"oldTestament\":\"Old Testament\",\"books\":\"{n} books\"},"
                + "\"books\":[{\"index\":0,\"iso\":\"GEN\",\"abbrev\":\"Gn\",\"name\":\"Genesis\",\"chapters\":50}]}", null);
        assertNotNull(catalog);
        MediaItem ot = catalog.getChildren(BibleCarCatalog.ROOT_ID).get(1);
        assertEquals("Old Testament", ot.mediaMetadata.title);
        assertEquals("1 books", ot.mediaMetadata.subtitle);
    }

    @Test
    public void loadsSyncedJsonAndPrefersLocalDownloadedFiles() throws Exception {
        File root = tempFolder.newFolder("files");
        File audioDir = new File(root, BibleCarCatalog.AUDIO_DIR_NAME);
        assertTrue(audioDir.mkdirs());
        File localFile = new File(audioDir, "ara-sl-23.mp3");
        try (FileOutputStream fos = new FileOutputStream(localFile)) {
            fos.write(new byte[]{1, 2, 3});
        }

        String json = "{"
                + "\"schemaVersion\": 1,"
                + "\"lang\": \"pt\","
                + "\"version\": \"ara\","
                + "\"versionLabel\": \"ARA\","
                + "\"ext\": \"mp3\","
                + "\"cdnBase\": \"https://example.com/audios/pt/ARA/\","
                + "\"lastPlayed\": {\"bookIdx\": 18, \"chapter\": 23, \"title\": \"Salmos 23\", \"trackId\": \"ara-sl-23\"},"
                + "\"books\": [{\"index\": 18, \"iso\": \"PSA\", \"abbrev\": \"sl\", \"name\": \"Salmos\", \"chapters\": 150, \"testament\": \"OT\"}]"
                + "}";
        try (FileOutputStream fos = new FileOutputStream(new File(root, BibleCarCatalog.CATALOG_FILE_NAME))) {
            fos.write(json.getBytes(StandardCharsets.UTF_8));
        }

        BibleCarCatalog catalog = BibleCarCatalog.loadFromDirectory(root);
        assertNotNull(catalog.getLastPlayed());
        assertEquals("Salmos 23", catalog.getLastPlayed().title);

        // Local file exists for chapter 23, CDN fallback for chapter 24
        BibleCarCatalog.Book psalms = catalog.getBooks().get(0);
        File foundLocal = catalog.findLocalAudioFile(psalms, 23);
        assertNotNull(foundLocal);
        assertEquals(localFile.getAbsolutePath(), foundLocal.getAbsolutePath());
        assertEquals("https://example.com/audios/pt/ARA/PSA/PSA%2024.mp3", catalog.buildCdnUrl("PSA", 24));
    }

    private static final String PLANS_JSON = "{\"version\":\"otb\",\"books\":["
            + "{\"index\":0,\"iso\":\"GEN\",\"abbrev\":\"Gn\",\"name\":\"Gênesis\",\"chapters\":50},"
            + "{\"index\":18,\"iso\":\"PSA\",\"abbrev\":\"Sl\",\"name\":\"Salmos\",\"chapters\":150}],"
            + "\"plans\":[{\"id\":\"a-7\",\"title\":\"Meu plano\",\"started\":true,\"days\":["
            + "{\"day\":1,\"portions\":[[0,1,1],[18,23,1]]},"
            + "{\"day\":2,\"portions\":[[0,2,1],[18,24,0]]},"
            + "{\"day\":3,\"portions\":[[0,3,0],[40,1,0]]}]},"
            + "{\"id\":\"b\",\"title\":\"Outro\",\"started\":false,\"days\":[{\"day\":1,\"portions\":[[0,1,0]]}]}]}";

    @Test
    public void plansAreTheFirstOfAtMostFourTabs() {
        BibleCarCatalog catalog = BibleCarCatalog.parseJson(PLANS_JSON, null);
        assertNotNull(catalog);
        List<MediaItem> tabs = catalog.getChildren(BibleCarCatalog.ROOT_ID);
        assertEquals(4, tabs.size());
        assertEquals(BibleCarCatalog.PLANS_ID, tabs.get(0).mediaId);
        assertEquals("Planos", tabs.get(0).mediaMetadata.title);

        List<MediaItem> plans = catalog.getChildren(BibleCarCatalog.PLANS_ID);
        assertEquals("Meu plano", plans.get(0).mediaMetadata.title);
        assertEquals("Dia 2 de 3", plans.get(0).mediaMetadata.subtitle);
        assertEquals("1 dias", plans.get(1).mediaMetadata.subtitle);

        List<MediaItem> days = catalog.getChildren("plan:a-7");
        assertEquals("Continuar: Dia 2", days.get(0).mediaMetadata.title);
        assertEquals("Gênesis 2, Salmos 24", days.get(0).mediaMetadata.subtitle.toString());
        assertEquals("✓ Dia 1", days.get(1).mediaMetadata.title);
        assertEquals(4, days.size());
        // A plan not started has nothing to continue.
        assertEquals("Dia 1", catalog.getChildren("plan:b").get(0).mediaMetadata.title);
    }

    @Test
    public void aPlanDayPlaysFromWhatIsLeftAndGoesOnToTheNextDays() {
        BibleCarCatalog catalog = BibleCarCatalog.parseJson(PLANS_JSON, null);
        assertNotNull(catalog);
        BibleCarCatalog.ChapterPlaybackQueue queue = catalog.buildQueueForMediaId("planday:2:a-7");
        assertNotNull(queue);
        // Day 3's second chapter has no book in this voice, and stays out.
        assertEquals(3, queue.items.size());
        assertEquals(1, queue.startIndex);
        assertEquals("planitem:2:2:1:a-7", queue.items.get(1).mediaId);
        assertEquals("Salmos 24", queue.items.get(1).mediaMetadata.title);
        assertEquals("planitem:2:3:0:a-7", queue.items.get(2).mediaId);
        // Heard already: from its beginning.
        assertEquals(0, catalog.buildQueueForMediaId("planday:1:a-7").startIndex);
        assertEquals(null, catalog.buildQueueForMediaId("planday:9:a-7"));
    }

    @Test
    public void whatIsHeardInTheCarShowsBeforeTheAppMarksIt() throws Exception {
        File root = tempFolder.newFolder("plans");
        BibleCarCatalog catalog = BibleCarCatalog.parseJson(PLANS_JSON, root);
        assertNotNull(catalog);
        assertEquals("a-7", catalog.writeHeard("2:2:1:a-7", 1000L));
        assertEquals("b", catalog.writeHeard("1:1:0:b", 2000L));
        assertEquals(null, catalog.writeHeard("1:8:0:b", 3000L));
        String[] written = new File(root, BibleCarCatalog.HEARD_DIR_NAME).list();
        assertEquals(2, written.length);
        // Only finished files, named by the time heard, for the app to read in order.
        java.util.Arrays.sort(written);
        assertEquals("1000-2-1.json", written[0]);
        assertEquals("2000-1-0.json", written[1]);

        BibleCarCatalog after = BibleCarCatalog.parseJson(PLANS_JSON, root);
        assertNotNull(after);
        assertEquals("Dia 3 de 3", after.getChildren(BibleCarCatalog.PLANS_ID).get(0).mediaMetadata.subtitle);
        assertEquals("✓ Dia 1", after.getChildren("plan:b").get(0).mediaMetadata.title);
    }

    private static void writeFile(File root, String name, String json) throws Exception {
        try (FileOutputStream fos = new FileOutputStream(new File(root, name))) {
            fos.write(json.getBytes(StandardCharsets.UTF_8));
        }
    }

    /** What the service does while the chapter plays. */
    private static void playing(File root, String mediaId, long positionMs, long at) {
        BibleCarCatalog.LastPlayed last = BibleCarCatalog.loadFromDirectory(root).describe(mediaId);
        assertNotNull(last);
        assertTrue(BibleCarCatalog.writeLast(root, last, positionMs, at));
    }

    @Test
    public void continueGoesOnInThePlanAtTheSamePoint() throws Exception {
        File root = tempFolder.newFolder("resume");
        writeFile(root, BibleCarCatalog.CATALOG_FILE_NAME, PLANS_JSON);
        playing(root, "planitem:2:2:1:a-7", 61_000L, 1000L);

        BibleCarCatalog catalog = BibleCarCatalog.loadFromDirectory(root);
        MediaItem recent = catalog.getChildren(BibleCarCatalog.HOME_ID).get(0);
        assertEquals(BibleCarCatalog.RECENT_ID, recent.mediaId);
        assertEquals("Continuar: Salmos 24", recent.mediaMetadata.title);
        assertEquals("Meu plano · Dia 2", recent.mediaMetadata.subtitle);
        for (BibleCarCatalog.ChapterPlaybackQueue queue : new BibleCarCatalog.ChapterPlaybackQueue[]{
                catalog.buildQueueForMediaId(BibleCarCatalog.RECENT_ID), catalog.buildResumptionQueue()}) {
            assertNotNull(queue);
            assertEquals("planitem:2:2:1:a-7", queue.items.get(queue.startIndex).mediaId);
            assertEquals(61_000L, queue.startPositionMs);
            assertEquals(3, queue.items.size());
        }
        // The same in Planos → "Continuar: Dia 2"; another day starts at its beginning.
        assertEquals(61_000L, catalog.buildQueueForMediaId("planday:2:a-7").startPositionMs);
        assertEquals(0L, catalog.buildQueueForMediaId("planday:3:a-7").startPositionMs);
    }

    @Test
    public void continueMovesOnWhenThePlanChapterWasHeardToTheEnd() throws Exception {
        File root = tempFolder.newFolder("resume-next");
        writeFile(root, BibleCarCatalog.CATALOG_FILE_NAME, PLANS_JSON);
        playing(root, "planitem:2:2:1:a-7", 61_000L, 1000L);
        assertEquals("a-7", BibleCarCatalog.loadFromDirectory(root).writeHeard("2:2:1:a-7", 2000L));

        BibleCarCatalog.ChapterPlaybackQueue queue = BibleCarCatalog.loadFromDirectory(root).buildResumptionQueue();
        assertEquals("planitem:3:3:0:a-7", queue.items.get(queue.startIndex).mediaId);
        assertEquals(0L, queue.startPositionMs);
    }

    @Test
    public void continueFollowsTheLatestOfTheCarAndTheApp() throws Exception {
        File root = tempFolder.newFolder("resume-latest");
        writeFile(root, BibleCarCatalog.CATALOG_FILE_NAME, PLANS_JSON.replaceFirst("\\{",
                "{\"lastPlayed\":{\"bookIdx\":0,\"chapter\":9,\"title\":\"Gênesis 9\"},"));
        assertEquals(8, BibleCarCatalog.loadFromDirectory(root).buildResumptionQueue().startIndex);

        playing(root, "chapter:0:5", 7000L, 1000L);
        BibleCarCatalog.ChapterPlaybackQueue inCar = BibleCarCatalog.loadFromDirectory(root).buildResumptionQueue();
        assertEquals("chapter:0:5", inCar.items.get(inCar.startIndex).mediaId);
        assertEquals(7000L, inCar.startPositionMs);

        // Then, on the phone, a chapter of a plan.
        writeFile(root, BibleCarCatalog.LAST_APP_FILE_NAME,
                "{\"bookIdx\":0,\"chapter\":3,\"planId\":\"a-7\",\"day\":3,\"positionMs\":5000,\"at\":2000}");
        BibleCarCatalog.ChapterPlaybackQueue inApp = BibleCarCatalog.loadFromDirectory(root).buildResumptionQueue();
        assertEquals("planitem:3:3:0:a-7", inApp.items.get(inApp.startIndex).mediaId);
        assertEquals(5000L, inApp.startPositionMs);

        // A file the app is halfway through writing is as if it weren't there.
        writeFile(root, BibleCarCatalog.LAST_APP_FILE_NAME, "{\"bookIdx\":0,");
        assertEquals(4, BibleCarCatalog.loadFromDirectory(root).buildResumptionQueue().startIndex);
    }

    @Test
    public void continueFallsBackToTheBookWhenThePlanIsGone() throws Exception {
        File root = tempFolder.newFolder("resume-gone");
        writeFile(root, BibleCarCatalog.LAST_APP_FILE_NAME,
                "{\"bookIdx\":18,\"chapter\":23,\"planId\":\"gone\",\"day\":3,\"positionMs\":5000,\"at\":2000}");
        // Even with no synced catalog.
        BibleCarCatalog.ChapterPlaybackQueue queue = BibleCarCatalog.loadFromDirectory(root).buildResumptionQueue();
        assertEquals("chapter:18:23", queue.items.get(queue.startIndex).mediaId);
        assertEquals(5000L, queue.startPositionMs);
    }

    @Test
    public void idToFileNameEncodesNonAsciiLikeTypeScript() {
        assertEquals("ara-gn-1.mp3", BibleCarCatalog.idToFileName("ara-gn-1", "mp3"));
        assertEquals("ara-j_uf3_-1.mp3", BibleCarCatalog.idToFileName("ara-jó-1", "mp3"));
    }
}
