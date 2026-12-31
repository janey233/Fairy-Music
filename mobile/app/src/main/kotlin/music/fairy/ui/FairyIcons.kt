package music.fairy.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

object FairyIcons {
    private fun icon(path: String): ImageVector = ImageVector.Builder(
        name = "fairy", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f
    ).addPath(pathData = addPathNodes(path), fill = SolidColor(Color.Black)).build()

    private fun strokeIcon(path: String): ImageVector = ImageVector.Builder(
        name = "fairyStroke", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f
    ).addPath(
        pathData = addPathNodes(path),
        fill = null,
        stroke = SolidColor(Color.Black),
        strokeLineWidth = 1.9f,
        strokeLineCap = androidx.compose.ui.graphics.StrokeCap.Round,
        strokeLineJoin = androidx.compose.ui.graphics.StrokeJoin.Round,
    ).build()

    val Play: ImageVector by lazy { icon("M7,4 L20,12 L7,20 Z") }
    val Pause: ImageVector by lazy { icon("M6,5 L10,5 L10,19 L6,19 Z M14,5 L18,5 L18,19 L14,19 Z") }
    val Next: ImageVector by lazy { icon("M5,5 L15,12 L5,19 Z M16,5 L19,5 L19,19 L16,19 Z") }
    val Prev: ImageVector by lazy { icon("M19,5 L9,12 L19,19 Z M5,5 L8,5 L8,19 L5,19 Z") }
    val Heart: ImageVector by lazy { icon("M12,21 C12,21 3,15.3 3,8.8 C3,6.1 5,4 7.7,4 C9.4,4 10.9,4.9 12,6.2 C13.1,4.9 14.6,4 16.3,4 C19,4 21,6.1 21,8.8 C21,15.3 12,21 12,21 Z") }
    val HeartLine: ImageVector by lazy {
        strokeIcon("M12,20.5 C12,20.5 3.5,15.1 3.5,8.8 C3.5,6.3 5.4,4.5 7.7,4.5 C9.4,4.5 10.8,5.3 12,6.8 C13.2,5.3 14.6,4.5 16.3,4.5 C18.6,4.5 20.5,6.3 20.5,8.8 C20.5,15.1 12,20.5 12,20.5 Z")
    }
    val Queue: ImageVector by lazy { icon("M4,6 L14,6 L14,8 L4,8 Z M4,11 L14,11 L14,13 L4,13 Z M4,16 L10,16 L10,18 L4,18 Z M16,6 L20,6 L20,17 L15,17 L15,15 L18,15 L18,6 Z M14,15 A3,2.2 0,1 1,17,17.2 A3,2.2 0,1 1,14,15 Z") }
    val Timer: ImageVector by lazy { icon("M12,4 A8.5,8.5 0,1 0,20.5 12.5 A8.5,8.5 0,0 0,12 4 Z M12,6.2 A6.3,6.3 0,1 1,12 18.8 A6.3,6.3 0,0 1,12 6.2 Z M11,7.5 L13,7.5 L13,12 L16,14 L15,15.5 L11,12.8 Z M9,1.5 L15,1.5 L15,3 L9,3 Z") }
    val Speed: ImageVector by lazy { icon("M12,5 A9.5,9.5 0,0 0,2.5 14.5 L4.8,14.5 A7.2,7.2 0,0 1,19.2 14.5 L21.5,14.5 A9.5,9.5 0,0 0,12 5 Z M13.5,13.2 L17.5,8.5 L15.2,7.2 L12,12.2 A2,2 0,1 0,13.5,13.2 Z") }
    val Close: ImageVector by lazy { strokeIcon("M6,6 L18,18 M18,6 L6,18") }
    val ChevronDown: ImageVector by lazy { strokeIcon("M5,9 L12,16 L19,9") }
    val Music: ImageVector by lazy { icon("M12,3 L12,13.55 C11.41,13.21 10.73,13 10,13 C7.79,13 6,14.79 6,17 C6,19.21 7.79,21 10,21 C12.21,21 14,19.21 14,17 L14,7 L20,7 L20,3 L12,3 Z") }
    val Headphones: ImageVector by lazy { strokeIcon("M4,14 L4,11 A8,8 0,0 1,20 11 L20,14 M4,13 L6.5,13 L6.5,19 L4.5,19 A0.5,0.5 0,0 1,4 18.5 Z M20,13 L17.5,13 L17.5,19 L19.5,19 A0.5,0.5 0,0 0,20 18.5 Z") }
    val Settings: ImageVector by lazy { strokeIcon("M12,8.5 A3.5,3.5 0,1 0,12 15.5 A3.5,3.5 0,0 0,12 8.5 Z M12,2.5 L13.6,2.5 L14.2,4.8 L16.1,5.7 L18.2,4.7 L19.3,5.8 L18.3,7.9 L19.2,9.8 L21.5,10.4 L21.5,12 L21.5,13.6 L19.2,14.2 L18.3,16.1 L19.3,18.2 L18.2,19.3 L16.1,18.3 L14.2,19.2 L13.6,21.5 L12,21.5 L10.4,21.5 L9.8,19.2 L7.9,18.3 L5.8,19.3 L4.7,18.2 L5.7,16.1 L4.8,14.2 L2.5,13.6 L2.5,12 L2.5,10.4 L4.8,9.8 L5.7,7.9 L4.7,5.8 L5.8,4.7 L7.9,5.7 L9.8,4.8 L10.4,2.5 Z") }
    val Search: ImageVector by lazy { strokeIcon("M10.5,4 A6.5,6.5 0,1 0,10.5 17 A6.5,6.5 0,1 0,10.5 4 Z M15.6,15.6 L21,21") }
}
