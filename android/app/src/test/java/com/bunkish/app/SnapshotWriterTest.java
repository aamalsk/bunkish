package com.bunkish.app;

import static org.junit.Assert.*;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public class SnapshotWriterTest {
    private static final class MemoryTarget implements SnapshotWriter.Target {
        final Map<String, String> files = new HashMap<>();
        String generation;
        int failAt = -1;
        int step;
        boolean corruptSnapshot;
        MemoryTarget() { files.put("previous/snapshot.json", "previous data"); files.put("previous/commit.json", "previous commit"); }
        private void checkpoint() throws IOException { if (++step == failAt) throw new IOException("Provider interrupted"); }
        public boolean exists(String id) { return files.keySet().stream().anyMatch(path -> path.startsWith(id + "/")); }
        public void createGeneration(String id) throws IOException { checkpoint(); generation = id; }
        public void writeNew(String name, String value) throws IOException {
            checkpoint();
            String path = generation + "/" + name;
            if (files.containsKey(path)) throw new IOException("Existing file");
            files.put(path, value);
        }
        public String read(String name) throws IOException {
            checkpoint();
            return corruptSnapshot && name.equals("snapshot.json") ? "truncated" : files.get(generation + "/" + name);
        }
    }

    @Test public void interruptedPublicationPreservesEveryPreviousFile() throws Exception {
        for (int step = 1; step <= 5; step++) {
            MemoryTarget target = new MemoryTarget();
            target.failAt = step;
            try { SnapshotWriter.publish(target, "next", "new data", "new commit"); fail("Failure was not propagated"); }
            catch (IOException expected) {}
            assertEquals("previous data", target.files.get("previous/snapshot.json"));
            assertEquals("previous commit", target.files.get("previous/commit.json"));
            if (step <= 4) assertFalse(target.files.containsKey("next/commit.json"));
        }
    }

    @Test public void failedReadbackNeverPublishesTheCommit() throws Exception {
        MemoryTarget target = new MemoryTarget();
        target.corruptSnapshot = true;
        try { SnapshotWriter.publish(target, "next", "new data", "new commit"); fail("Corruption was not detected"); }
        catch (IOException expected) {}
        assertFalse(target.files.containsKey("next/commit.json"));
    }

    @Test public void existingGenerationCannotBeOverwritten() throws Exception {
        MemoryTarget target = new MemoryTarget();
        SnapshotWriter.publish(target, "next", "new data", "new commit");
        Map<String, String> before = new HashMap<>(target.files);
        try { SnapshotWriter.publish(target, "next", "replacement", "replacement commit"); fail("Existing generation was overwritten"); }
        catch (IOException expected) {}
        assertEquals(before, target.files);
    }

    @Test public void digestUsesStandardSha256Bytes() throws Exception {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", SnapshotWriter.sha256("abc"));
        assertNotEquals(SnapshotWriter.sha256("abc"), SnapshotWriter.sha256("abd"));
    }
}
