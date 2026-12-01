<script setup>
// Настройки → Производители: какие марки собираю и как они сокращаются на карточке
import { ref, reactive } from 'vue';
import { Plus, Trash2, Check, Pencil, X } from 'lucide-vue-next';
import { collection, addBrand, updateBrand, deleteBrand, brandUsage } from '../collection.js';
import { suggestShort, SHORT_MAX } from '../core/brand.js';
import { toast } from '../composables/toast.js';
import { carsCount } from '../composables/format.js';

// ====== Новый производитель ======
const draft = reactive({ name: '', short: '' });
const shortTouched = ref(false); // пока сокращение не трогали — подставляем его из названия

function onDraftName() {
  if (!shortTouched.value) draft.short = suggestShort(draft.name);
}

function onAdd() {
  const name = draft.name.trim();
  if (!name) return;
  if (collection.brands.some(b => b.name.toLowerCase() === name.toLowerCase())) {
    toast('Такой производитель уже есть', 'error');
    return;
  }
  addBrand({ name, short: draft.short });
  toast(`Добавлен: ${name}`);
  draft.name = '';
  draft.short = '';
  shortTouched.value = false;
}

// ====== Изменение ======
const editingId = ref(null);
const edit = reactive({ name: '', short: '' });

function startEdit(brand) {
  editingId.value = brand.id;
  edit.name = brand.name;
  edit.short = brand.short;
}

function saveEdit(brand) {
  if (!edit.name.trim()) return;
  updateBrand(brand, edit);
  editingId.value = null;
}

function onDelete(brand) {
  const used = brandUsage(brand);
  const question = used
    ? `Удалить «${brand.name}»? У ${carsCount(used)} производитель станет не указан.`
    : `Удалить «${brand.name}»?`;
  if (!confirm(question)) return;
  deleteBrand(brand);
  toast('Производитель удалён');
}
</script>

<template>
  <section class="panel">
    <h2>Производители</h2>
    <p>Марки, которые вы собираете. Сокращение показывается на карточке машинки.</p>

    <TransitionGroup v-if="collection.brands.length" name="brand" tag="ul" class="brands">
      <li v-for="b in collection.brands" :key="b.id" class="brand">
        <template v-if="editingId === b.id">
          <input v-model="edit.name" class="input" aria-label="Название" @keyup.enter="saveEdit(b)" />
          <input v-model="edit.short" class="input short" :maxlength="SHORT_MAX" aria-label="Сокращение" @keyup.enter="saveEdit(b)" />
          <button class="icon-btn" aria-label="Сохранить" @click="saveEdit(b)"><Check /></button>
          <button class="icon-btn" aria-label="Отмена" @click="editingId = null"><X /></button>
        </template>
        <template v-else>
          <span class="tag tag-brand">{{ b.short }}</span>
          <span class="brand-name">{{ b.name }}</span>
          <button class="icon-btn" aria-label="Изменить" @click="startEdit(b)"><Pencil /></button>
          <button class="icon-btn danger" aria-label="Удалить" @click="onDelete(b)"><Trash2 /></button>
        </template>
      </li>
    </TransitionGroup>

    <form class="brand-add" @submit.prevent="onAdd">
      <input v-model="draft.name" class="input" placeholder="Название, например Hot Wheels" aria-label="Название производителя" @input="onDraftName" />
      <input
        v-model="draft.short"
        class="input short"
        placeholder="HW"
        :maxlength="SHORT_MAX"
        aria-label="Сокращение"
        @input="shortTouched = true"
      />
      <button type="submit" class="btn btn-primary" :disabled="!draft.name.trim()"><Plus />Добавить</button>
    </form>
  </section>
</template>

<style scoped>
.panel { padding: 18px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--border); }
h2 { margin: 0 0 8px; font-size: 16px; }
p { margin: 0 0 14px; color: var(--muted); line-height: 1.5; }

.brands { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; margin: 0 0 14px; padding: 0; list-style: none; }
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 6px 6px 12px;
  border-radius: 12px;
  background: var(--surface-2);
}
.brand .tag { min-width: 44px; justify-content: center; }
.brand-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.brand .input { flex: 1; min-height: 40px; }
.icon-btn { flex: none; width: 36px; height: 36px; background: transparent; }
.icon-btn:hover { background: var(--surface-3); }
.icon-btn svg { width: 18px; height: 18px; }
.icon-btn.danger { color: var(--danger); }

.brand-add { display: flex; flex-wrap: wrap; gap: 8px; }
.brand-add .input:first-child { flex: 1 1 180px; min-width: 0; }
.short { flex: 0 0 76px !important; text-align: center; text-transform: uppercase; font-weight: 700; }
.brand-add .btn { flex: 1 1 140px; }

.brand-enter-active, .brand-leave-active { transition: opacity .25s, transform .25s var(--ease); }
.brand-enter-from, .brand-leave-to { opacity: 0; transform: translateX(-12px); }
</style>
