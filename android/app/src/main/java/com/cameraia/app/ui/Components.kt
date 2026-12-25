package com.cameraia.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

val Corner = RoundedCornerShape(6.dp)

/** Botón de icono de 48 dp. [active] = función encendida. */
@Composable
fun IconAction(
    glyph: Glyph, label: String, onClick: () -> Unit, modifier: Modifier = Modifier,
    active: Boolean = false, enabled: Boolean = true, tint: Color = Ink.Text,
) {
    Box(
        modifier
            .size(48.dp)
            .clip(CircleShape)
            .background(if (active) Ink.Accent else Ink.Panel.copy(alpha = 0.82f))
            .border(1.dp, Ink.Line, CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        GlyphIcon(glyph, if (!enabled) Ink.Soft.copy(alpha = 0.45f) else if (active) Ink.Bg else tint)
    }
}

@Composable
fun TextAction(
    text: String, onClick: () -> Unit, modifier: Modifier = Modifier,
    primary: Boolean = false, danger: Boolean = false, enabled: Boolean = true,
) {
    val base = if (danger) Ink.Error else Ink.Accent
    Box(
        modifier
            .defaultMinSize(minWidth = 64.dp, minHeight = 48.dp)
            .clip(Corner)
            .background(if (primary && enabled) base else Color.Transparent)
            .border(1.dp, if (enabled) (if (primary) base else if (danger) Ink.Error else Ink.Soft) else Ink.Line, Corner)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text, style = Type.Label,
            color = if (!enabled) Ink.Soft else if (primary) Ink.Bg else if (danger) Ink.Error else Ink.Text,
        )
    }
}

/** Pestaña de la tira de modos. */
@Composable
fun ModeTab(text: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    Column(
        Modifier
            .heightIn(min = 48.dp)
            .selectable(selected = selected, enabled = enabled, role = Role.Tab, onClick = onClick)
            .padding(horizontal = 14.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text, style = Type.Label, maxLines = 1, color = if (!enabled) Ink.Soft.copy(alpha = 0.5f) else if (selected) Ink.Accent else Ink.Soft)
        Spacer(Modifier.size(5.dp))
        Box(Modifier.size(width = 18.dp, height = 2.dp).background(if (selected) Ink.Accent else Color.Transparent))
    }
}

/** Interruptor compacto con texto. */
@Composable
fun RowScope.ToggleChip(text: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .weight(1f)
            .heightIn(min = 48.dp)
            .clip(Corner)
            .background(if (on) Ink.Line else Ink.Panel)
            .border(1.dp, if (on) Ink.Accent else Ink.Line, Corner)
            .toggleable(value = on, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = 8.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(if (on) Ink.Accent else Ink.Soft.copy(alpha = 0.4f)))
        Spacer(Modifier.width(8.dp))
        Text(text, style = Type.Label, color = if (on) Ink.Text else Ink.Soft, maxLines = 1)
    }
}

/** Ajuste a lo ancho: toda la fila enciende o apaga. */
@Composable
fun SettingRow(title: String, detail: String, on: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = Type.Body, color = if (enabled) Ink.Text else Ink.Soft)
            Text(detail, style = Type.Small)
        }
        Spacer(Modifier.width(12.dp))
        Switch(checked = on, onCheckedChange = null, enabled = enabled)
    }
}

@Composable
fun QuestionField(state: TextFieldState, modifier: Modifier = Modifier) {
    BasicTextField(
        state = state,
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 96.dp)
            .clip(Corner)
            .background(Ink.Bg)
            .border(1.dp, Ink.Soft, Corner)
            .padding(12.dp)
            .semantics { contentDescription = "Pregunta para la IA" },
        textStyle = Type.Body,
        cursorBrush = SolidColor(Ink.Accent),
        lineLimits = TextFieldLineLimits.MultiLine(minHeightInLines = 3, maxHeightInLines = 6),
    )
}

@Composable
fun Divider() {
    Box(Modifier.fillMaxWidth().height(1.dp).background(Ink.Line))
}

/** Esquinas del recuadro, sin cerrar los lados. */
fun DrawScope.corners(topLeft: Offset, box: Size, color: Color, length: Float, width: Float) {
    val l = topLeft.x
    val t = topLeft.y
    val r = l + box.width
    val b = t + box.height
    val n = minOf(length, box.width / 2, box.height / 2)
    fun seg(x1: Float, y1: Float, x2: Float, y2: Float) = drawLine(color, Offset(x1, y1), Offset(x2, y2), width, StrokeCap.Square)
    seg(l, t, l + n, t); seg(l, t, l, t + n)
    seg(r, t, r - n, t); seg(r, t, r, t + n)
    seg(l, b, l + n, b); seg(l, b, l, b - n)
    seg(r, b, r - n, b); seg(r, b, r, b - n)
}
