<script setup>
// Добавление и редактирование машинки. Порядок фото меняется перетаскиванием — мышью и пальцем.
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue';
import Sortable from 'sortablejs';
import { Capacitor } from '@capacitor/core';
import { ImagePlus, Camera, X, Sparkles } from 'lucide-vue-next';
import { safeParseInt, normalizeQuantity } from '../core/car.js';
import { collection, addCar, updateCar, addBrand, filesToImages, imageUrl, setTrade } from '../collection.js';
import { findDuplicate } from '../recognize.js';
import { garageMode } from '../composables/garage.js';
import { closeSheet } from '../composables/sheets.js';
import { toast } from '../composables/toast.js';

// draft — черновик из распознавания по фото: { name, modelYear, realYear, brandId, newBrand, images, confidence, photoFound }
const props = defineProps({
  carId: { type: String, default: null },
  draft: { type: Object, default: null }
});

const car = computed(() => props.carId ? collection.cars.find(c => c.id === props.carId) : null);
const draft = props.draft;
const recognized = !!draft?.name;
// Новая машинка, добавленная на вкладке «На обмен», сразу попадает в этот список
const forTrade = !props.carId && garageMode.value === 'trade';

// Производитель, которого ещё нет в списке: заводится при сохранении карточки
const NEW_BRAND = '__new__';
const newBrand = draft?.newBrand ?? null;

const source = car.value ?? draft ?? {};
const form = reactive({
  name: source.name ?? '',
  realYear: source.realYear ?? '',
  modelYear: source.modelYear ?? '',
  price: source.price ?? '',
  quantity: source.quantity ?? 1,
  brandId: source.brandId ?? (newBrand ? NEW_BRAND : '')
});
const images = ref([...(source.images ?? [])]);
const loadingPhotos = ref(false);
// На телефоне — отдельная плитка «Камера»; на ПК камеры нет, там только выбор файлов
const isAndroid = Capacitor.getPlatform() === 'android';
const nameError = ref(false);

// Распознавание дало и фото из Google, и снимок пользователя — обложку выбирает пользователь.
// Выбор пропадает, если одно из двух фото убрали из карточки.
const coverOptions = draft?.photoFound && draft.images?.length >= 2
  ? [{ img: draft.images[0], label: 'Фото из Google' }, { img: draft.images[1], label: 'Ваш снимок' }]
  : [];
const coverChoices = computed(() => coverOptions.filter(o => images.value.includes(o.img)));

function setCover(img) {
  const i = images.value.indexOf(img);
  if (i <= 0) return;
  images.value.splice(i, 1);
  images.value.unshift(img);
}

async function onFiles(e) {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  loadingPhotos.value = true;
  try {
    images.value.push(...await filesToImages(files));
  } catch (err) {
    console.error(err);
    toast('Не удалось добавить фото', 'error');
  } finally {
    loadingPhotos.value = false;
  }
}

function removePhoto(i) {
  images.value.splice(i, 1);
}

function save() {
  const name = form.name.trim();
  if (!name) { nameError.value = true; return; }
  if (form.brandId === NEW_BRAND) {
    const same = collection.brands.find(b => b.name.toLowerCase() === newBrand.name.toLowerCase());
    form.brandId = (same ?? addBrand(newBrand)).id;
  }
  const fields = {
    name,
    realYear: safeParseInt(form.realYear),
    modelYear: safeParseInt(form.modelYear),
    price: safeParseInt(form.price),
    quantity: normalizeQuantity(form.quantity),
    brandId: collection.brands.some(b => b.id === form.brandId) ? form.brandId : null
  };
  if (forTrade) {
    // Такая уже есть в гараже — вторую карточку не заводим, отмечаем существующую
    const existing = draft?.forceNew ? null : findDuplicate(name, fields.brandId);
    if (existing) {
      setTrade(existing, true);
      closeSheet();
      toast(`«${existing.name}» уже есть в гараже — добавлена в список на обмен`);
      return;
    }
    fields.trade = true;
  }
  if (car.value) updateCar(car.value, fields, [...images.value]);
  else addCar(fields, [...images.value]);
  closeSheet();
  toast(car.value ? 'Изменения сохранены' : forTrade ? 'Машинка добавлена в гараж и в список на обмен' : 'Машинка добавлена');
}

// ====== Перетаскивание фото ======
const photosEl = ref(null);
let sortable = null;

onMounted(() => {
  sortable = Sortable.create(photosEl.value, {
    animation: 220,
    draggable: '.photo',
    filter: '.photo-remove',
    preventOnFilter: false,
    delay: 150,             // на телефоне — после короткого удержания, чтобы не мешать прокрутке
    delayOnTouchOnly: true,
    ghostClass: 'photo-ghost',
    chosenClass: 'photo-chosen',
    onEnd({ item, from, oldIndex, newIndex, oldDraggableIndex, newDraggableIndex }) {
      if (oldIndex === newIndex) return;
      // возвращаем элемент на место — порядок по массиву перестроит сам Vue
      from.removeChild(item);
      from.insertBefore(item, from.children[oldIndex] ?? null);
      const [moved] = images.value.splice(oldDraggableIndex, 1);
      images.value.splice(newDraggableIndex, 0, moved);
    }
  });
});
onBeforeUnmount(() => sortable?.destroy());
</script>

<template>
  <form class="car-form" @submit.prevent="save">
    <h2>{{ car ? 'Изменить машинку' : recognized ? 'Найдено по фото' : forTrade ? 'Машинка на обмен' : 'Новая машинка' }}</h2>

    <div v-if="recognized" class="found-note" :class="{ unsure: draft.confidence === 'low' }">
      <Sparkles />
      <span>
        {{ draft.confidence === 'low' ? 'Поисковик не уверен в ответе — проверьте данные внимательно.' : 'Проверьте данные и поправьте, если что-то не так.' }}
        <template v-if="!draft.photoFound"> Фото модели найти не удалось — пока стоит ваш снимок.</template>
      </span>
    </div>

    <div v-if="coverChoices.length === 2" class="field">
      <span>Обложка карточки</span>
      <div class="cover-choice">
        <button
          v-for="o in coverChoices"
          :key="o.img"
          type="button"
          class="cover-option"
          :class="{ active: images[0] === o.img }"
          :aria-pressed="images[0] === o.img"
          @click="setCover(o.img)"
        >
          <img :src="imageUrl(o.img)" alt="" />
          <span>{{ o.label }}</span>
        </button>
      </div>
    </div>

    <label class="field">
      <span>Название *</span>
      <input
        v-model="form.name"
        class="input"
        :class="{ invalid: nameError }"
        placeholder="Например, Nissan Skyline GT-R"
        @input="nameError = false"
      />
      <small v-if="nameError" class="error">Введите название</small>
    </label>

    <label class="field">
      <span>Производитель</span>
      <select v-model="form.brandId" class="input select">
        <option value="">Не указан</option>
        <option v-if="newBrand" :value="NEW_BRAND">＋ {{ newBrand.name }} ({{ newBrand.short }}) — новый</option>
        <option v-for="b in collection.brands" :key="b.id" :value="b.id">{{ b.name }} ({{ b.short }})</option>
      </select>
      <small v-if="form.brandId === NEW_BRAND" class="hint">Будет добавлен в список производителей</small>
      <small v-else-if="!collection.brands.length" class="hint">Список производителей заводится в Настройках</small>
    </label>

    <div class="row">
      <label class="field">
        <span>Год модели</span>
        <input v-model="form.modelYear" class="input" type="number" inputmode="numeric" placeholder="2024" />
      </label>
      <label class="field">
        <span>Год реальной машины</span>
        <input v-model="form.realYear" class="input" type="number" inputmode="numeric" placeholder="1989" />
      </label>
    </div>

    <div class="row">
      <label class="field">
        <span>Стоимость за штуку, ₽</span>
        <input v-model="form.price" class="input" type="number" inputmode="numeric" placeholder="0" />
      </label>
      <label class="field">
        <span>Количество</span>
        <input v-model="form.quantity" class="input" type="number" inputmode="numeric" min="1" placeholder="1" />
      </label>
    </div>

    <div class="field">
      <span>Фото <em v-if="images.length > 1">— перетащите, чтобы поменять порядок, первое — обложка</em></span>
      <div ref="photosEl" class="photos">
        <div v-for="(img, i) in images" :key="img + i" class="photo">
          <img :src="imageUrl(img)" alt="" draggable="false" />
          <span v-if="i === 0" class="photo-cover">Обложка</span>
          <button type="button" class="photo-remove" aria-label="Убрать фото" @click="removePhoto(i)"><X /></button>
        </div>
        <label v-if="isAndroid && !loadingPhotos" class="photo-add">
          <Camera /><span>Камера</span>
          <input type="file" accept="image/*" capture="environment" hidden @change="onFiles" />
        </label>
        <label class="photo-add" :class="{ busy: loadingPhotos }">
          <span v-if="loadingPhotos" class="spinner"></span>
          <template v-else><ImagePlus /><span>{{ isAndroid ? 'Галерея' : 'Добавить' }}</span></template>
          <input type="file" accept="image/*" multiple hidden @change="onFiles" />
        </label>
      </div>
    </div>

    <div class="actions">
      <button type="button" class="btn btn-ghost" @click="closeSheet">Отмена</button>
      <button type="submit" class="btn btn-primary" :disabled="loadingPhotos">Сохранить</button>
    </div>
  </form>
</template>

<style scoped>
.car-form { display: grid; gap: 14px; }
h2 { margin: 0 0 4px; font-family: var(--font-display); font-size: 24px; text-transform: uppercase; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.input.invalid { border-color: var(--danger); }
.found-note {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 10px 12px;
  border-radius: 12px;
  background: rgba(0, 240, 255, .08);
  box-shadow: inset 0 0 0 1px rgba(0, 240, 255, .3);
  font-size: 13.5px;
  line-height: 1.45;
}
.found-note svg { flex: none; width: 18px; height: 18px; color: var(--cyan); margin-top: 1px; }
.found-note.unsure { background: rgba(255, 0, 60, .1); box-shadow: inset 0 0 0 1px rgba(255, 0, 60, .4); }
.found-note.unsure svg { color: var(--red); }
.error { color: var(--danger); font-size: 12.5px; }
.hint { color: var(--faint); font-size: 12.5px; }
.select {
  appearance: none;
  cursor: pointer;
  padding-right: 40px;
  background: var(--surface-2) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%239b9ba8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E") no-repeat right 14px center;
}
.select option { background: var(--surface-2); }
em { font-style: normal; color: var(--faint); font-weight: 500; }

.cover-choice { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.cover-option {
  display: grid;
  gap: 6px;
  padding: 6px 6px 8px;
  border: 2px solid var(--surface-3);
  border-radius: 14px;
  background: var(--surface-2);
  color: var(--muted);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color .2s, color .2s;
}
.cover-option img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 9px; }
.cover-option.active { border-color: var(--accent); color: var(--text); }

.photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); gap: 8px; }
.photo, .photo-add {
  position: relative;
  aspect-ratio: 1;
  border-radius: 12px;
  overflow: hidden;
}
.photo { background: var(--surface-2); cursor: grab; touch-action: manipulation; }
.photo img { width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.photo-cover {
  position: absolute;
  left: 6px;
  bottom: 6px;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 10.5px;
  font-weight: 700;
}
.photo-remove {
  position: absolute;
  top: 5px;
  right: 5px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, .7);
  color: #fff;
}
.photo-remove svg { width: 15px; height: 15px; }
.photo-ghost { opacity: .35; }
.photo-chosen { transform: scale(1.04); box-shadow: 0 8px 20px rgba(0, 0, 0, .5); }
.photo-add {
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 4px;
  border: 1.5px dashed var(--surface-3);
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color .2s, color .2s;
}
.photo-add:hover { border-color: var(--accent); color: var(--text); }
.photo-add svg { width: 24px; height: 24px; }

.actions { display: grid; grid-template-columns: 1fr 2fr; gap: 10px; margin-top: 6px; }
</style>
