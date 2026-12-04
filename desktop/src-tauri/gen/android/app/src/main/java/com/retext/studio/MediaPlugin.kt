package com.retext.studio

import android.app.Activity
import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import androidx.media3.effect.OverlayEffect
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.roundToLong

@InvokeArg
class PathArgs { lateinit var path: String }

@InvokeArg
class ExportArgs {
    lateinit var input: String
    lateinit var output: String
    lateinit var job: String
    lateinit var durations: List<Double>
}

@InvokeArg
class TextArgs { lateinit var name: String; lateinit var text: String }

@TauriPlugin
@UnstableApi
class MediaPlugin(private val activity: Activity) : Plugin(activity) {
    private val io = Executors.newFixedThreadPool(2)

    // Paths passed to the native media engine must refer to private application files.
    private fun privateFile(path: String): File {
        val file = File(path).canonicalFile
        val root = File(activity.applicationInfo.dataDir).canonicalPath
        require(file.path.startsWith(root + File.separator)) { "Invalid internal media path" }
        return file
    }

    private fun runIo(invoke: Invoke, work: () -> JSObject) {
        io.execute {
            try { invoke.resolve(work()) }
            catch (error: Exception) { invoke.reject(error.message ?: "Media operation failed") }
        }
    }

    @Command
    fun probe(invoke: Invoke) = runIo(invoke) {
        val path = invoke.parseArgs(PathArgs::class.java).path
        val source = Uri.parse(path)
        val resolver = activity.contentResolver
        var title = File(path).name
        val file = if (source.scheme == "content") {
            resolver.query(source, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) title = it.getString(0) ?: title
            }
            val dir = File(activity.filesDir, "imports").apply { mkdirs() }
            val extension = title.substringAfterLast('.', "mp4").lowercase()
            val target = File(dir, UUID.randomUUID().toString() + "." +
                (if (extension in listOf("mp4", "mov", "mkv", "webm")) extension else "mp4"))
            try {
                val stream = resolver.openInputStream(source) ?: error("Video could not be opened")
                stream.use { input -> target.outputStream().use { input.copyTo(it) } }
            } catch (error: Exception) {
                target.delete()
                throw error
            }
            target
        } else privateFile(path)

        val metadata = MediaMetadataRetriever()
        try {
            metadata.setDataSource(file.path)
            fun integer(key: Int) = metadata.extractMetadata(key)?.toIntOrNull() ?: 0
            val width = integer(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
            val height = integer(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
            val duration = metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toDoubleOrNull()?.div(1000) ?: 0.0
            require(width > 0 && height > 0 && duration > 0) { "Format video tidak didukung perangkat ini." }
            val rotated = integer(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) % 180 != 0
            val frames = integer(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)
            val fps = if (frames > 0) (frames / duration).coerceIn(1.0, 240.0) else 30.0
            JSObject().apply {
                put("path", file.path)
                put("title", title)
                put("width", if (rotated) height else width)
                put("height", if (rotated) width else height)
                put("duration", duration)
                put("fps", fps)
                put("codec", metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE) ?: "video")
            }
        } catch (error: Exception) {
            if (source.scheme == "content") file.delete()
            throw error
        } finally {
            metadata.release()
        }
    }

    @Command
    fun extract(invoke: Invoke) = runIo(invoke) {
        val source = privateFile(invoke.parseArgs(PathArgs::class.java).path)
        val wav = File.createTempFile("speech-", ".wav", activity.cacheDir)
        try {
            decodeSpeech(source, wav)
            JSObject().apply { put("path", wav.path) }
        } catch (error: Exception) {
            wav.delete()
            throw error
        }
    }

    private fun decodeSpeech(source: File, wav: File) {
        val extractor = MediaExtractor()
        var decoder: MediaCodec? = null
        try {
            extractor.setDataSource(source.path)
            val track = (0 until extractor.trackCount).firstOrNull {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: error("Video tidak memiliki jalur audio.")
            extractor.selectTrack(track)
            val input = extractor.getTrackFormat(track)
            val codec = MediaCodec.createDecoderByType(input.getString(MediaFormat.KEY_MIME)!!)
            decoder = codec
            codec.configure(input, null, null, 0)
            codec.start()

            var rate = input.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            var channels = input.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            var encoding = AudioFormat.ENCODING_PCM_16BIT
            var inputDone = false
            var outputDone = false
            var lastProgress = android.os.SystemClock.elapsedRealtime()
            val info = MediaCodec.BufferInfo()

            RandomAccessFile(wav, "rw").use { file ->
                file.write(ByteArray(44))
                val output = ByteArray(32768)
                var used = 0
                var phase = 0
                var sum = 0.0
                var count = 0
                var samples = 0L
                fun append(sample: Int) {
                    output[used++] = sample.toByte()
                    output[used++] = (sample shr 8).toByte()
                    samples++
                    if (used == output.size) { file.write(output); used = 0 }
                }
                while (!outputDone) {
                    if (!inputDone) {
                        val index = codec.dequeueInputBuffer(10000)
                        if (index >= 0) {
                            val buffer = codec.getInputBuffer(index)!!
                            val size = extractor.readSampleData(buffer, 0)
                            if (size < 0) {
                                codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                inputDone = true
                            } else {
                                codec.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
                                extractor.advance()
                            }
                        }
                    }
                    val index = codec.dequeueOutputBuffer(info, 10000)
                    if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        val format = codec.outputFormat
                        rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                        encoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING))
                            format.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
                        require(rate > 0 && channels > 0)
                        require(encoding == AudioFormat.ENCODING_PCM_16BIT || encoding == AudioFormat.ENCODING_PCM_FLOAT)
                    } else if (index >= 0) {
                        lastProgress = android.os.SystemClock.elapsedRealtime()
                        val pcm = (codec.getOutputBuffer(index) ?: ByteBuffer.allocate(0)).order(ByteOrder.nativeOrder())
                        if (info.size > 0) {
                            pcm.limit(info.offset + info.size)
                            pcm.position(info.offset)
                        }
                        val bytes = if (encoding == AudioFormat.ENCODING_PCM_FLOAT) 4 else 2
                        // Preserve an audio track's initial offset and gaps on the video timeline.
                        if (info.size > 0) {
                            val target = (info.presentationTimeUs.coerceAtLeast(0) / 1_000_000.0 * 16000).roundToLong()
                            if (target - samples > 1600 || samples == 0L) {
                                while (samples < target) append(0)
                            }
                        }
                        while (pcm.remaining() >= bytes * channels) {
                            var mono = 0.0
                            repeat(channels) { mono += if (bytes == 4) pcm.float * 32768.0 else pcm.short.toDouble() }
                            sum += mono / channels
                            count++
                            phase += 16000
                            if (phase >= rate) {
                                val sample = (sum / count).toInt().coerceIn(-32768, 32767)
                                while (phase >= rate) { append(sample); phase -= rate }
                                sum = 0.0
                                count = 0
                            }
                        }
                        outputDone = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                        codec.releaseOutputBuffer(index, false)
                    }
                    check(android.os.SystemClock.elapsedRealtime() - lastProgress < 15_000) { "Audio decoder timed out" }
                }
                require(samples > 0 && samples * 2 < Int.MAX_VALUE - 36)
                file.write(output, 0, used)
                val size = (samples * 2).toInt()
                val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
                header.put("RIFF".toByteArray()).putInt(size + 36).put("WAVEfmt ".toByteArray())
                header.putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
                header.put("data".toByteArray()).putInt(size)
                file.seek(0)
                file.write(header.array())
            }
        } finally {
            decoder?.release()
            extractor.release()
        }
    }

    @Command
    fun export(invoke: Invoke) {
        val args = invoke.parseArgs(ExportArgs::class.java)
        try {
            require(Regex("retext-[a-f0-9-]{36}").matches(args.job))
            require(args.durations.isNotEmpty() && args.durations.all { it.isFinite() && it > 0 })
            val input = privateFile(args.input)
            val dir = File(activity.cacheDir, args.job)
            val output = File(dir, "video.mp4")
            val ends = LongArray(args.durations.size)
            var elapsed = 0.0
            for (index in ends.indices) {
                elapsed += args.durations[index]
                ends[index] = (elapsed * 1_000_000).roundToLong()
            }
            val overlay = object : BitmapOverlay() {
                private var lastIndex = -1
                private var bitmap: Bitmap? = null
                override fun getBitmap(presentationTimeUs: Long): Bitmap {
                    val match = ends.binarySearch(presentationTimeUs)
                    val index = (if (match >= 0) match + 1 else -match - 1).coerceAtMost(ends.lastIndex)
                    if (index != lastIndex) {
                        bitmap = BitmapFactory.decodeFile(File(dir, "$index.png").path)
                            ?: error("Overlay frame not found")
                        lastIndex = index
                    }
                    return bitmap!!
                }
            }
            activity.runOnUiThread {
                try {
                    val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(input)))
                        .setEffects(Effects(emptyList(), listOf(OverlayEffect(listOf(overlay)))))
                        .build()
                    Transformer.Builder(activity)
                        .setVideoMimeType(MimeTypes.VIDEO_H264)
                        .addListener(object : Transformer.Listener {
                            override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                                runIo(invoke) {
                                    saveDownload(args.output, "video/mp4") { destination ->
                                        output.inputStream().use { it.copyTo(destination) }
                                    }
                                    JSObject()
                                }
                            }
                            override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                                invoke.reject(exportException.message ?: "MP4 export failed")
                            }
                        }).build().start(item, output.path)
                } catch (error: Exception) {
                    invoke.reject(error.message ?: "MP4 export failed")
                }
            }
        } catch (error: Exception) {
            invoke.reject(error.message ?: "MP4 export failed")
        }
    }

    @Command
    fun saveText(invoke: Invoke) = runIo(invoke) {
        val args = invoke.parseArgs(TextArgs::class.java)
        saveDownload(args.name, "text/plain") { it.write(args.text.toByteArray(Charsets.UTF_8)) }
        JSObject()
    }

    private fun saveDownload(name: String, mime: String, write: (java.io.OutputStream) -> Unit) {
        require(name == File(name).name && name.isNotBlank())
        val resolver = activity.contentResolver
        val metadata = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, metadata)
            ?: error("Could not create a file in Downloads")
        try {
            val stream = resolver.openOutputStream(uri) ?: error("Could not open the download")
            stream.use(write)
            resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } catch (error: Exception) {
            resolver.delete(uri, null, null)
            throw error
        }
    }
}
