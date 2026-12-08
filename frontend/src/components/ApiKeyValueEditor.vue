<template><div class="kv-editor"><div v-for="(row,index) in modelValue" :key="index" class="kv-row"><el-checkbox v-model="row.enabled" /><el-input v-model="row.key" placeholder="Key" /><el-input v-model="row.value" placeholder="Value" /><el-button text @click="remove(index)">×</el-button></div><el-button text @click="add">+ Add</el-button></div></template>
<script setup>
const props = defineProps({ modelValue: { type: Array, default: () => [] } });
const emit = defineEmits(['update:modelValue']);
function add() { emit('update:modelValue', [...props.modelValue, { key: '', value: '', enabled: true }]); }
function remove(index) { emit('update:modelValue', props.modelValue.filter((_, i) => i !== index)); }
</script>
