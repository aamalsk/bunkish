package com.bunkish.app;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** Immutable publication protocol, independent of a particular SAF provider. */
public final class SnapshotWriter {
    private SnapshotWriter() {}

    public interface Target {
        boolean exists(String generation) throws IOException;
        void createGeneration(String generation) throws IOException;
        void writeNew(String name, String content) throws IOException;
        String read(String name) throws IOException;
    }

    public static void publish(Target target, String generation, String snapshot, String commit) throws IOException {
        if (target.exists(generation)) throw new IOException("This snapshot generation already exists.");
        target.createGeneration(generation);
        // An interrupted snapshot is invisible until a complete commit is present.
        target.writeNew("snapshot.json", snapshot);
        if (!snapshot.equals(target.read("snapshot.json"))) throw new IOException("Snapshot verification failed.");
        target.writeNew("commit.json", commit);
        if (!commit.equals(target.read("commit.json"))) throw new IOException("Commit verification failed.");
    }

    public static String sha256(String value) throws IOException {
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte item : bytes) hex.append(String.format("%02x", item & 0xff));
            return hex.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IOException("SHA-256 is unavailable.", error);
        }
    }
}
