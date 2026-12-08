<template><div class="assert-editor"><div v-for="(row,index) in modelValue" :key="index" class="assert-row"><el-select v-model="row.type" style="width:130px"><el-option label="Status" value="status"/><el-option label="Text contains" value="text"/><el-option label="JSONPath" value="jsonpath"/></el-select><el-input v-if="row.type==='jsonpath'" v-model="row.path" placeholder="$.data.id"/><el-input v-model="row.expected" placeholder="Expected value"/><el-button text @click="remove(index)">×</el-button></div><el-button text @click="add">+ Add assertion</el-button></div></template>
<script setup>
const props = defineProps({ modelValue: { type: Array, default: () => [] } });
const emit = defineEmits(['update:modelValue']);
function add() { emit('update:modelValue', [...props.modelValue, { type: 'status', expected: '200', path: '' }]); }
function remove(index) { emit('update:modelValue', props.modelValue.filter((_, i) => i !== index)); }
</script>
