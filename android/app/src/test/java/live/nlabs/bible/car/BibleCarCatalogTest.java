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
        assertEquals(3, rootChildren.size()); // Salmos, Antigo Testamento, Novo Testamento
        assertEquals(BibleCarCatalog.PSALMS_ID, rootChildren.get(0).mediaId);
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
        MediaItem ot = catalog.getChildren(BibleCarCatalog.ROOT_ID).get(0);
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

    @Test
    public void idToFileNameEncodesNonAsciiLikeTypeScript() {
        assertEquals("ara-gn-1.mp3", BibleCarCatalog.idToFileName("ara-gn-1", "mp3"));
        assertEquals("ara-j_uf3_-1.mp3", BibleCarCatalog.idToFileName("ara-jó-1", "mp3"));
    }
}
