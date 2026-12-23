package com.parallelcode.phone

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** One minified line can hold a whole file, and laying it out would freeze the screen. */
private const val MAX_LINE_LENGTH = 2000
private const val MAX_ZOOM = 8f

private sealed interface FileContent {
    data class Picture(val bitmap: Bitmap) : FileContent
    data class Document(val text: String, val truncated: Boolean) : FileContent
    data class Failed(val message: String) : FileContent
}

private suspend fun loadFile(client: PhoneClient, taskId: String, path: String): FileContent =
    try {
        if (isImageFile(path)) {
            val bytes = client.fetchTaskImage(taskId, path)
            withContext(Dispatchers.Default) { decodeImage(bytes) }?.let { FileContent.Picture(it) }
                ?: FileContent.Failed("This phone cannot show this image.")
        } else {
            client.fetchTaskFile(taskId, path).let { FileContent.Document(it.content, it.truncated) }
        }
    } catch (e: ApiException) {
        val outdated = e.status == 403 || e.status == 404
        FileContent.Failed(if (outdated) "Update Parallel Code on your computer to open files here." else e.message.orEmpty())
    } catch (_: OutOfMemoryError) {
        // The desktop sends images of up to 25 MB, more than a small phone can decode.
        FileContent.Failed("This file is too big for this phone.")
    }

private fun decodeImage(bytes: ByteArray): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    val options = BitmapFactory.Options().apply { inSampleSize = imageSampleSize(bounds.outWidth, bounds.outHeight) }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

/** A file from the task's folder on the computer, over the whole screen. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FileViewer(
    taskId: String,
    link: FileLink,
    client: PhoneClient,
    onOpenFile: (FileLink) -> Unit,
    onBack: () -> Unit,
) {
    Dialog(
        onDismissRequest = onBack,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        MatchSystemBarIcons()
        Scaffold(
            containerColor = MaterialTheme.colorScheme.background,
            topBar = {
                Column {
                    TopAppBar(
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = MaterialTheme.colorScheme.surface,
                            titleContentColor = MaterialTheme.colorScheme.onSurface,
                            navigationIconContentColor = MaterialTheme.colorScheme.primary,
                        ),
                        navigationIcon = {
                            IconButton(onClick = onBack) {
                                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                            }
                        },
                        title = {
                            Column {
                                Text(
                                    link.path.substringAfterLast('/').substringAfterLast('\\'),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.titleMedium,
                                )
                                Text(
                                    link.path,
                                    maxLines = 1,
                                    overflow = TextOverflow.StartEllipsis,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = AppTheme.extra.textMuted,
                                )
                            }
                        },
                    )
                    HorizontalDivider(thickness = 1.dp, color = AppTheme.extra.border)
                }
            },
        ) { padding ->
            // Another file starts unloaded, unzoomed and at its own cited line.
            key(link) { FileBody(taskId, link, client, onOpenFile, Modifier.padding(padding).fillMaxSize()) }
        }
    }
}

/** A dialog has a window of its own, which does not inherit the app's status bar icon color. */
@Composable
private fun MatchSystemBarIcons() {
    val view = LocalView.current
    val lightBars = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).run {
            isAppearanceLightStatusBars = lightBars
            isAppearanceLightNavigationBars = lightBars
        }
    }
}

@Composable
private fun FileBody(
    taskId: String,
    link: FileLink,
    client: PhoneClient,
    onOpenFile: (FileLink) -> Unit,
    modifier: Modifier,
) {
    var attempt by remember { mutableIntStateOf(0) }
    var content by remember { mutableStateOf<FileContent?>(null) }
    LaunchedEffect(attempt) {
        content = null
        content = loadFile(client, taskId, link.path)
    }
    when (val current = content) {
        null -> Box(modifier, contentAlignment = Alignment.Center) { CircularProgressIndicator(strokeWidth = 2.dp) }
        is FileContent.Failed -> Column(modifier.padding(16.dp)) {
            Text(current.message, color = MaterialTheme.colorScheme.error)
            TextButton(onClick = { attempt++ }) { Text("Try again") }
        }
        is FileContent.Picture -> ZoomableImage(current.bitmap, link.path, modifier)
        is FileContent.Document -> Column(modifier) {
            if (current.truncated) {
                Text(
                    "This file is too large for the phone; showing the start.",
                    Modifier
                        .fillMaxWidth()
                        .background(AppTheme.extra.warningBannerBg)
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    color = AppTheme.extra.warningText,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            when {
                current.text.isEmpty() -> Text("This file is empty.", Modifier.padding(16.dp), color = AppTheme.extra.textMuted)
                // A cited line exists only in the source, not in the formatted document.
                isMarkdownFile(link.path) && link.line == null -> AgentMarkdown(
                    current.text,
                    onOpenFile,
                    Modifier.fillMaxSize(),
                    document = link.path,
                )
                else -> TextLines(current.text, link.line)
            }
        }
    }
}

@Composable
private fun TextLines(text: String, citedLine: Int?) {
    val lines = remember(text) { text.lines() }
    val cited = citedLine?.let { (it - 1).coerceAtMost(lines.lastIndex) }
    // A few lines above the cited one give it context.
    val list = rememberLazyListState(initialFirstVisibleItemIndex = ((cited ?: 0) - 3).coerceAtLeast(0))
    SelectionContainer {
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(vertical = 8.dp)) {
            itemsIndexed(lines) { index, line ->
                Text(
                    if (line.length > MAX_LINE_LENGTH) line.take(MAX_LINE_LENGTH) + "… (more on your computer)" else line,
                    Modifier
                        .fillMaxWidth()
                        .background(if (index == cited) AppTheme.extra.inputBg else Color.Transparent)
                        .padding(horizontal = 12.dp),
                    fontFamily = AppFonts.mono,
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                )
            }
        }
    }
}

/** Pinch to zoom, drag to move, double tap to zoom in and back out. */
@Composable
private fun ZoomableImage(bitmap: Bitmap, description: String, modifier: Modifier) {
    var zoom by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val image = remember(bitmap) { bitmap.asImageBitmap() }
    Box(
        modifier
            .clipToBounds()
            .pointerInput(Unit) {
                detectTransformGestures { centroid, pan, change, _ ->
                    val next = (zoom * change).coerceIn(1f, MAX_ZOOM)
                    val middle = Offset(size.width / 2f, size.height / 2f)
                    // Keep the point between the fingers under them while the image grows.
                    val moved = offset + (centroid - middle - offset) * (1f - next / zoom) + pan
                    val limitX = size.width * (next - 1f) / 2f
                    val limitY = size.height * (next - 1f) / 2f
                    offset = Offset(moved.x.coerceIn(-limitX, limitX), moved.y.coerceIn(-limitY, limitY))
                    zoom = next
                }
            }
            .pointerInput(Unit) {
                detectTapGestures(onDoubleTap = {
                    zoom = if (zoom > 1f) 1f else 2.5f
                    offset = Offset.Zero
                })
            },
        contentAlignment = Alignment.Center,
    ) {
        Image(
            image,
            contentDescription = description,
            Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = zoom
                    scaleY = zoom
                    translationX = offset.x
                    translationY = offset.y
                },
        )
    }
}
