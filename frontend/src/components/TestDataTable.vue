<template>
  <div
    ref="grid"
    class="test-data-grid"
    :tabindex="!rows.length && !disabled ? 0 : undefined"
    :aria-label="t('scenarioDrawer.defaultDataTitle')"
    @click.self="focusEmpty"
    @keydown="onGridKey"
    @copy="copyCells"
    @paste="pasteCells"
  >
    <el-table :data="rows" border :max-height="maxHeight" size="small" :empty-text="t('scenarioDrawer.dataEmpty')">
      <template #empty>
        <div class="empty-grid" @click="focusEmpty">{{ t('scenarioDrawer.dataEmpty') }}</div>
      </template>
      <el-table-column type="index" width="48" />
      <el-table-column v-for="(column, col) in columns" :key="column" :label="column" min-width="150" class-name="test-data-value">
        <template #header>
          {{ column }}<span v-if="required.has(column)" class="required"> *</span>
        </template>
        <template #default="{ row, $index }">
          <div
            class="data-cell"
            :class="{ selected: isSelected($index, col), active: isAt(edge, $index, col) }"
            :data-row="$index"
            :data-col="col"
            :tabindex="cellTabIndex($index, col)"
            :aria-label="`${column}, ${$index + 1}: ${row[column] ?? ''}`"
            @focus="focusCell($index, col)"
            @pointerdown="startSelection($event, $index, col)"
            @pointerenter="extendSelection($event, $index, col)"
            @dblclick="startEdit($index, col)"
          >
            <textarea
              v-if="isAt(editor, $index, col)"
              v-model="draft"
              rows="1"
              :aria-label="column"
              class="cell-editor"
              @pointerdown.stop
              @keydown.stop="onEditorKey"
              @blur="finishEdit()"
            />
            <span v-else :title="String(row[column] ?? '')">{{ row[column] }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column width="48" fixed="right" align="center">
        <template #default="{ $index }">
          <el-button
            link type="danger" :icon="Delete" :disabled="disabled"
            :title="t('scenarioDrawer.deleteRow')" :aria-label="t('scenarioDrawer.deleteRow')"
            @click="removeRow($index)"
          />
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Delete } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { useI18n } from '../i18n';
import { cellRange, copyCellRange, parseCellBlock, pasteCellBlock } from '../test-data-clipboard.mjs';

const props = defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true },
  required: { type: Set, required: true },
  disabled: Boolean,
  maxHeight: { type: Number, default: 350 }
});
const emit = defineEmits(['edit', 'remove', 'paste']);
const { t } = useI18n();
const grid = ref();
const anchor = ref(null);
const edge = ref(null);
const editor = ref(null);
const draft = ref('');
const first = { row: 0, column: 0 };
const selection = computed(() => anchor.value && edge.value ? cellRange(anchor.value, edge.value) : null);
let dragPointer = null;

function isAt(point, row, column) {
  return point?.row === row && point.column === column;
}

function isSelected(row, column) {
  const range = selection.value;
  return range && row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;
}

function cellTabIndex(row, column) {
  return !props.disabled && isAt(edge.value ?? first, row, column) ? 0 : -1;
}

function selectCell(row, column, extend = false) {
  const point = { row, column };
  if (!extend || !anchor.value) anchor.value = point;
  edge.value = point;
}

function focusCell(row, column) {
  if (!props.disabled && !anchor.value) selectCell(row, column);
}

function focusEmpty() {
  if (!props.disabled && !props.rows.length) grid.value?.focus();
}

function cellElement({ row, column }) {
  return grid.value?.querySelector(`[data-row="${row}"][data-col="${column}"]`);
}

function focusSelection(scroll = false) {
  const cell = edge.value && cellElement(edge.value);
  cell?.focus({ preventScroll: true });
  if (scroll) cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function startSelection(event, row, column) {
  if (props.disabled || event.button !== 0) return;
  event.preventDefault();
  selectCell(row, column, event.shiftKey);
  event.currentTarget.focus({ preventScroll: true });
  if (event.pointerType === 'mouse') dragPointer = event.pointerId;
}

function extendSelection(event, row, column) {
  if (props.disabled || event.pointerId !== dragPointer || !(event.buttons & 1)) return;
  selectCell(row, column, true);
  focusSelection();
}

function stopDrag() {
  dragPointer = null;
}

async function startEdit(row, column, initialValue) {
  if (props.disabled || editor.value) return;
  selectCell(row, column);
  draft.value = initialValue ?? String(props.rows[row]?.[props.columns[column]] ?? '');
  editor.value = { row, column };
  await nextTick();
  const input = cellElement({ row, column })?.querySelector('textarea');
  input?.focus();
  if (initialValue !== undefined) input?.setSelectionRange(draft.value.length, draft.value.length);
}

function finishEdit(save = true, refocus = false) {
  if (!editor.value) return;
  const { row, column } = editor.value;
  const field = props.columns[column];
  editor.value = null;
  if (save && props.rows[row] && draft.value !== String(props.rows[row][field] ?? '')) {
    emit('edit', row, field, draft.value);
  }
  if (refocus) focusSelection();
}

function onEditorKey(event) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
    event.preventDefault();
    finishEdit(event.key === 'Enter', true);
  }
}

function onGridKey(event) {
  if (props.disabled || !props.rows.length || !props.columns.length || !event.target.matches('.data-cell')) return;
  const point = edge.value ?? first;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    anchor.value = first;
    edge.value = { row: props.rows.length - 1, column: props.columns.length - 1 };
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const direction = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
  if (direction) {
    event.preventDefault();
    const row = Math.max(0, Math.min(props.rows.length - 1, point.row + direction[0]));
    const column = Math.max(0, Math.min(props.columns.length - 1, point.column + direction[1]));
    selectCell(row, column, event.shiftKey);
    focusSelection(true);
  } else if (event.key === 'Enter' || event.key === 'F2' || event.key.length === 1) {
    event.preventDefault();
    startEdit(point.row, point.column, event.key.length === 1 ? event.key : undefined);
  }
}

function copyCells(event) {
  if (!selection.value || !event.target.matches('.data-cell') || !event.clipboardData) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain', copyCellRange(props.rows, props.columns, selection.value));
}

async function pasteCells(event) {
  if (props.disabled || !props.columns.length || !(event.target === grid.value || event.target.matches('.data-cell'))) return;
  if (!event.clipboardData?.types.includes('text/plain')) return;
  event.preventDefault();
  const block = parseCellBlock(event.clipboardData.getData('text/plain'));
  const start = selection.value ? { row: selection.value.top, column: selection.value.left } : first;
  const nextRows = pasteCellBlock(props.rows, props.columns, start, block);
  if (!nextRows) return ElMessage.warning(t('scenarioDrawer.pasteTooWide'));
  emit('paste', nextRows);
  await nextTick();
  selectCell(start.row, start.column);
  focusSelection(true);
}

function resetSelection() {
  editor.value = null;
  anchor.value = null;
  edge.value = null;
  stopDrag();
}

function removeRow(index) {
  resetSelection();
  emit('remove', index);
}

watch([() => props.rows, () => props.columns], resetSelection);
onMounted(() => {
  window.addEventListener('pointerup', stopDrag);
  window.addEventListener('pointercancel', stopDrag);
  window.addEventListener('blur', stopDrag);
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerup', stopDrag);
  window.removeEventListener('pointercancel', stopDrag);
  window.removeEventListener('blur', stopDrag);
});
</script>

<style scoped>
.test-data-grid:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 1px; }
.test-data-grid :deep(td.test-data-value),
.test-data-grid :deep(td.test-data-value > .cell) { padding: 0; }
.data-cell {
  display: flex;
  height: 32px;
  align-items: center;
  padding-inline: 8px;
  cursor: cell;
  outline: none;
  user-select: none;
  scroll-margin-inline-end: 48px;
}
.data-cell > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.data-cell.selected { background: var(--el-color-primary-light-9); }
.data-cell.active, .data-cell:focus-visible { box-shadow: inset 0 0 0 1px var(--el-color-primary); }
.data-cell:has(.cell-editor) { padding: 0; }
.cell-editor {
  display: block;
  width: 100%;
  height: 100%;
  padding: 5px 7px;
  border: 1px solid var(--el-color-primary);
  outline: none;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font: inherit;
  line-height: 20px;
  resize: none;
  white-space: pre;
}
.empty-grid { width: 100%; cursor: cell; }
</style>
