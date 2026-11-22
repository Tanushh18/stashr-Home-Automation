package com.tanush.stashr.tv.sync

import java.io.File
import java.io.RandomAccessFile

/**
 * Makes Matroska (.mkv) movies seekable.
 *
 * Many MKVs (HandBrake and others) keep the jump index ("Cues") at the very end of the file and, at the start,
 * only a pointer to a second header. The player does not follow that pointer, so it believes the movie cannot be
 * jumped in. The fix is tiny and permanent: the first header's pointer is rewritten, in place, to point straight at
 * the Cues. Nothing is copied and the picture and sound are never touched (about 8 bytes change).
 */
object MkvIndex {
    private const val ID_EBML = 0x1A45DFA3L
    private const val ID_SEGMENT = 0x18538067L
    private const val ID_SEEKHEAD = 0x114D9B74L
    private const val ID_SEEK = 0x4DBBL
    private const val ID_SEEKID = 0x53ABL
    private const val ID_SEEKPOS = 0x53ACL
    private const val ID_CUES = 0x1C53BB6BL
    private const val ID_CLUSTER = 0x1F43B675L
    private const val ID_TAGS = 0x1254C367L
    private const val ID_CHAPTERS = 0x1043A770L
    private const val ID_ATTACHMENTS = 0x1941A469L

    sealed class Result {
        /** The movie already carries a usable pointer to its index. */
        object AlreadyIndexed : Result()
        /** Not a Matroska file, or one this code cannot read. */
        class Unsupported(val why: String) : Result()
        /** The index could not be found or the header has no room for a pointer. */
        class Unfixable(val why: String) : Result()
        class Fixable(val patches: List<Patch>, val cuesAt: Long) : Result()
    }

    class Patch(val offset: Long, val bytes: ByteArray)

    private class Entry(val id: Long, val pos: Long, val idOffset: Long, val idLen: Int, val posOffset: Long, val posLen: Int)
    private class Head(val id: Long, val idLen: Int, val size: Long, val sizeLen: Int) { val dataOffsetFrom get() = idLen + sizeLen }

    private fun readHead(f: RandomAccessFile, at: Long): Head? {
        if (at < 0 || at + 2 > f.length()) return null
        f.seek(at)
        val b0 = f.read(); if (b0 < 0) return null
        val idLen = Integer.numberOfLeadingZeros(b0) - 23   // 1..4
        if (idLen !in 1..4) return null
        var id = b0.toLong()
        repeat(idLen - 1) { val b = f.read(); if (b < 0) return null; id = (id shl 8) or b.toLong() }
        val s0 = f.read(); if (s0 < 0) return null
        val sizeLen = Integer.numberOfLeadingZeros(s0) - 23 // 1..8
        if (sizeLen !in 1..8) return null
        var size = (s0 and (0xFF shr sizeLen)).toLong()
        var allOnes = size == (0xFF shr sizeLen).toLong()
        repeat(sizeLen - 1) { val b = f.read(); if (b < 0) return null; size = (size shl 8) or b.toLong(); if (b != 0xFF) allOnes = false }
        return Head(id, idLen, if (allOnes) -1 else size, sizeLen)
    }

    private fun readUInt(f: RandomAccessFile, at: Long, len: Int): Long { f.seek(at); var v = 0L; repeat(len) { v = (v shl 8) or f.read().toLong() }; return v }

    /** The pointers inside the SeekHead that starts at [at]. */
    private fun seekEntries(f: RandomAccessFile, at: Long): List<Entry> {
        val h = readHead(f, at)?.takeIf { it.id == ID_SEEKHEAD && it.size in 0..65536 } ?: return emptyList()
        val out = ArrayList<Entry>()
        var p = at + h.dataOffsetFrom
        val end = p + h.size
        while (p < end) {
            val s = readHead(f, p) ?: break
            if (s.size < 0) break
            val sStart = p + s.dataOffsetFrom
            if (s.id == ID_SEEK) {
                var idOff = -1L; var idLen = 0; var id = 0L; var posOff = -1L; var posLen = 0; var pos = 0L
                var q = sStart
                while (q < sStart + s.size) {
                    val c = readHead(f, q) ?: break
                    val d = q + c.dataOffsetFrom
                    if (c.id == ID_SEEKID && c.size in 1..4) { idOff = d; idLen = c.size.toInt(); id = readUInt(f, d, idLen) }
                    if (c.id == ID_SEEKPOS && c.size in 1..8) { posOff = d; posLen = c.size.toInt(); pos = readUInt(f, d, posLen) }
                    q = d + c.size
                }
                if (idOff >= 0 && posOff >= 0) out.add(Entry(id, pos, idOff, idLen, posOff, posLen))
            }
            p = sStart + s.size
        }
        return out
    }

    private fun isCuesAt(f: RandomAccessFile, at: Long): Boolean {
        val h = readHead(f, at) ?: return false
        if (h.id != ID_CUES || h.size <= 0 || at + h.dataOffsetFrom + h.size > f.length()) return false
        f.seek(at + h.dataOffsetFrom); return f.read().let { it == 0xBB || it == 0xBF }   // first child is a CuePoint (or the checksum before them)
    }

    /** Looks at the file and works out what, if anything, needs rewriting. [progress] gets 0..100 for the search at the end of the file. */
    fun analyse(file: File, progress: (Int) -> Unit = {}): Result {
        try {
            RandomAccessFile(file, "r").use { f ->
                val first = readHead(f, 0)
                if (first == null || first.id != ID_EBML || first.size < 0) return Result.Unsupported("not a Matroska file")
                val segAt = first.dataOffsetFrom + first.size
                val seg = readHead(f, segAt)
                if (seg == null || seg.id != ID_SEGMENT) return Result.Unsupported("no Matroska segment")
                val segStart = segAt + seg.dataOffsetFrom
                val len = f.length()

                // Every SeekHead before the first cluster.
                val heads = ArrayList<Long>(); val entries = ArrayList<Entry>()
                var p = segStart
                var guard = 0
                while (p < len && guard++ < 200) {
                    val h = readHead(f, p) ?: break
                    if (h.id == ID_CLUSTER || h.size < 0) break
                    if (h.id == ID_SEEKHEAD) { heads.add(p); entries.addAll(seekEntries(f, p)) }
                    p += h.dataOffsetFrom + h.size
                    if (p - segStart > 4 * 1024 * 1024) break
                }
                if (heads.isEmpty()) return Result.Unfixable("no seek header")
                val cuesEntry = entries.firstOrNull { it.id == ID_CUES }
                if (cuesEntry != null && isCuesAt(f, segStart + cuesEntry.pos)) return Result.AlreadyIndexed

                // Where the Cues really are: through the second SeekHead, else by looking at the end of the file.
                var cuesAt = -1L
                // The chain of headers can be several long (header -> header -> header -> Cues): follow it.
                val seen = HashSet<Long>(); val queue = ArrayDeque(entries.filter { it.id == ID_SEEKHEAD }.map { segStart + it.pos })
                while (queue.isNotEmpty() && cuesAt < 0 && seen.size < 16) {
                    val at = queue.removeFirst(); if (!seen.add(at)) continue
                    val es = seekEntries(f, at)
                    val c = es.firstOrNull { it.id == ID_CUES }
                    if (c != null && isCuesAt(f, segStart + c.pos)) { cuesAt = segStart + c.pos; break }
                    es.filter { it.id == ID_SEEKHEAD }.forEach { queue.addLast(segStart + it.pos) }
                }
                if (cuesAt < 0) cuesAt = findCuesAtEnd(f, segStart, progress)
                progress(100)
                if (cuesAt < 0) return Result.Unfixable("this file has no jump index")

                // Rewrite a pointer that the player does not need (to a second header, tags, chapters or attachments).
                val posValue = cuesAt - segStart
                val spare = listOf(ID_SEEKHEAD, ID_TAGS, ID_ATTACHMENTS, ID_CHAPTERS).firstNotNullOfOrNull { want ->
                    entries.firstOrNull { it.id == want && it.idLen == 4 && (it.posLen >= 8 || posValue < (1L shl (8 * it.posLen))) }
                } ?: return Result.Unfixable("the header has no spare pointer to reuse")
                val idBytes = ByteArray(4) { i -> ((ID_CUES shr (8 * (3 - i))) and 0xFF).toByte() }
                val posBytes = ByteArray(spare.posLen) { i -> ((posValue shr (8 * (spare.posLen - 1 - i))) and 0xFF).toByte() }
                return Result.Fixable(listOf(Patch(spare.idOffset, idBytes), Patch(spare.posOffset, posBytes)), cuesAt)
            }
        } catch (e: Exception) { return Result.Unsupported(e.message ?: "unreadable") }
    }

    /** The last place in the final 24 MB that really is a Cues element, or -1. */
    private fun findCuesAtEnd(f: RandomAccessFile, segStart: Long, progress: (Int) -> Unit): Long {
        val len = f.length()
        val window = minOf(len - segStart, 24L * 1024 * 1024)
        val from = len - window
        val chunk = 1024 * 1024
        val buf = ByteArray(chunk + 4)
        var best = -1L
        var pos = from
        while (pos < len) {
            f.seek(pos); val n = f.read(buf, 0, minOf(buf.size.toLong(), len - pos).toInt()); if (n <= 0) break
            for (i in 0..n - 4) if (buf[i] == 0x1C.toByte() && buf[i + 1] == 0x53.toByte() && buf[i + 2] == 0xBB.toByte() && buf[i + 3] == 0x6B.toByte() && isCuesAt(f, pos + i)) best = pos + i
            progress(((pos - from + n) * 100 / window).toInt().coerceIn(0, 99))
            pos += chunk
        }
        return best
    }

    /** Applies the rewrite to the file itself and flushes it. */
    fun apply(file: File, fix: Result.Fixable) {
        RandomAccessFile(file, "rw").use { f ->
            val lock = try { f.channel.tryLock() } catch (e: Exception) { null }   // nobody else touches the file meanwhile
            try { for (p in fix.patches) { f.seek(p.offset); f.write(p.bytes) }; f.fd.sync() } finally { try { lock?.release() } catch (e: Exception) { } }
        }
    }
}
