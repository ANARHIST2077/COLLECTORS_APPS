<script setup>
// Распознавание по фото: пользователь видит только снимок, этапы и примерное время.
// Итог — черновик карточки (форма с подставленными данными) или подсказка, что такая машинка уже есть.
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { Camera, PenLine, Plus, RotateCcw, Eye } from 'lucide-vue-next';
import {
  prepareImage, askGemini, downloadFirstImage, matchBrand, newBrandDraft, findDuplicate,
  expectedDuration, rememberDuration, RecognizeError
} from '../recognize.js';
import { filesToImages, imageUrl, changeQuantity } from '../collection.js';
import { closeSheet, openSheet } from '../composables/sheets.js';
import { toast } from '../composables/toast.js';
import { PLACEHOLDER_IMAGE } from '../composables/format.js';

const props = defineProps({ file: { type: File, required: true } });

const photo = ref(props.file);
const preview = ref('');
const state = ref('working'); // working | duplicate | notfound | error
const errorText = ref('');
const errorDetail = ref('');
const duplicate = ref(null);
let draft = null;

// ====== Этапы и прогресс ======
const SEARCH_PHRASES = [
  'Отправляем снимок поисковику',
  'Ищем модель по фото',
  'Сверяем с каталогами коллекционеров',
  'Уточняем производителя',
  'Ищем год выпуска',
  'Ждём окончательный ответ поисковика'
];
const phase = ref('prepare'); // prepare | search | image | check | done
const elapsed = ref(0);
const expected = ref(expectedDuration());
let searchStart = 0;
let timer = null;

const phrase = computed(() => {
  if (phase.value === 'prepare') return 'Готовим снимок';
  if (phase.value === 'search') {
    const i = Math.floor(elapsed.value / expected.value * SEARCH_PHRASES.length);
    return SEARCH_PHRASES[Math.min(i, SEARCH_PHRASES.length - 1)];
  }
  if (phase.value === 'image') return 'Подбираем фото для карточки';
  if (phase.value === 'check') return 'Проверяем ваш гараж';
  return 'Готово';
});

// Время ответа заранее неизвестно — полоса плавно приближается к концу и не упирается в него
const progress = computed(() => {
  switch (phase.value) {
    case 'prepare': return 3;
    case 'search': return 5 + 80 * (1 - Math.exp(-2.3 * elapsed.value / expected.value));
    case 'image': return 90;
    case 'check': return 96;
    default: return 100;
  }
});

const remaining = computed(() => {
  if (phase.value === 'done') return '';
  if (phase.value !== 'search') return 'пара секунд';
  const left = Math.round((expected.value - elapsed.value) / 1000) + 3;
  return left > 3 ? `≈ ${left} сек` : 'почти готово';
});

// ====== Распознавание ======
let controller = null;
let alive = true;

async function run() {
  controller = new AbortController();
  state.value = 'working';
  phase.value = 'prepare';
  elapsed.value = 0;
  try {
    const { base64 } = await prepareImage(photo.value);

    phase.value = 'search';
    searchStart = performance.now();
    timer = setInterval(() => { elapsed.value = performance.now() - searchStart; }, 200);
    const result = await askGemini(base64, controller.signal);
    clearInterval(timer);
    if (!alive) return;
    rememberDuration(performance.now() - searchStart);

    if (!result.found) { state.value = 'notfound'; return; }

    phase.value = 'image';
    const [found, [own]] = await Promise.all([downloadFirstImage(result.imageUrls), filesToImages([photo.value])]);
    if (!alive) return;

    phase.value = 'check';
    const brand = matchBrand(result.manufacturer);
    draft = {
      name: result.name,
      modelYear: result.modelYear,
      realYear: result.realYear,
      brandId: brand?.id ?? null,
      newBrand: brand ? null : newBrandDraft(result.manufacturer),
      images: [found, own].filter(Boolean),
      confidence: result.confidence,
      photoFound: !!found
    };
    duplicate.value = findDuplicate(result.name, brand?.id);
    phase.value = 'done';
    await new Promise(r => setTimeout(r, 450)); // показать заполненную полосу
    if (!alive) return;

    if (duplicate.value) state.value = 'duplicate';
    else openDraft();
  } catch (err) {
    clearInterval(timer);
    if (!alive || err.name === 'AbortError') return;
    console.error(err);
    errorText.value = err instanceof RecognizeError ? err.message : 'Что-то пошло не так — попробуйте ещё раз';
    errorDetail.value = err.detail || (err instanceof RecognizeError ? '' : String(err?.message || err));
    state.value = 'error';
  }
}

function openDraft() {
  closeSheet();
  openSheet('form', { draft });
}

// Без распознавания: пустая форма, но со снимком
async function fillManually() {
  const [own] = await filesToImages([photo.value]);
  draft = { images: [own].filter(Boolean) };
  openDraft();
}

function addOneMore() {
  changeQuantity(duplicate.value, 1);
  toast(`«${duplicate.value.name}»: теперь ${duplicate.value.quantity} шт.`);
  closeSheet();
}

function openExisting() {
  const id = duplicate.value.id;
  closeSheet();
  openSheet('car', { carId: id });
}

function onRetake(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  setPhoto(file);
  run();
}

function setPhoto(file) {
  if (preview.value) URL.revokeObjectURL(preview.value);
  photo.value = file;
  preview.value = URL.createObjectURL(file);
}

onMounted(() => {
  setPhoto(props.file);
  run();
});
onBeforeUnmount(() => {
  alive = false;
  controller?.abort();
  clearInterval(timer);
  if (preview.value) URL.revokeObjectURL(preview.value);
});
</script>

<template>
  <div class="scan">
    <h2>Распознавание</h2>

    <div class="shot" :class="{ scanning: state === 'working' }">
      <img :src="preview" alt="Ваш снимок" />
      <div class="frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div class="beam" aria-hidden="true"></div>
    </div>

    <!-- идёт поиск -->
    <div v-if="state === 'working'" class="status" aria-live="polite">
      <Transition name="phrase" mode="out-in">
        <p :key="phrase" class="phrase">{{ phrase }}<span class="dots"><b>.</b><b>.</b><b>.</b></span></p>
      </Transition>
      <div class="bar" role="progressbar" :aria-valuenow="Math.round(progress)" aria-valuemin="0" aria-valuemax="100">
        <div class="bar-fill" :style="{ width: progress + '%' }"></div>
      </div>
      <p class="eta">{{ remaining }}</p>
      <button class="btn btn-ghost btn-block" @click="closeSheet">Отмена</button>
    </div>

    <!-- такая уже есть -->
    <div v-else-if="state === 'duplicate'" class="status">
      <p class="title">Похоже, эта машинка уже есть в гараже</p>
      <div class="existing">
        <img :src="duplicate.images[0] ? imageUrl(duplicate.images[0]) : PLACEHOLDER_IMAGE" alt="" />
        <div>
          <strong>{{ duplicate.name }}</strong>
          <span>{{ duplicate.quantity }} шт.</span>
        </div>
      </div>
      <div class="buttons">
        <button class="btn btn-primary" @click="addOneMore"><Plus />Ещё одна такая (+1)</button>
        <button class="btn" @click="openExisting"><Eye />Открыть карточку</button>
        <button class="btn btn-ghost" @click="openDraft">Это другая — создать новую</button>
      </div>
    </div>

    <!-- не нашли или ошибка -->
    <div v-else class="status">
      <p class="title">{{ state === 'notfound' ? 'Не удалось узнать модель' : errorText }}</p>
      <p v-if="state === 'error' && errorDetail" class="detail">{{ errorDetail }}</p>
      <p v-if="state === 'notfound'" class="hint">Сфотографируйте машинку крупнее и при хорошем свете — или заполните карточку сами.</p>
      <div class="buttons">
        <button v-if="state === 'error'" class="btn btn-primary" @click="run"><RotateCcw />Повторить</button>
        <label class="btn" :class="{ 'btn-primary': state === 'notfound' }">
          <Camera />Сфотографировать ещё раз
          <input type="file" accept="image/*" capture="environment" hidden @change="onRetake" />
        </label>
        <button class="btn btn-ghost" @click="fillManually"><PenLine />Заполнить вручную</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.scan { display: grid; gap: 16px; }
h2 { margin: 0; font-family: var(--font-display); font-size: 24px; text-transform: uppercase; }

/* ====== Снимок со сканером ====== */
.shot {
  position: relative;
  aspect-ratio: 4 / 3;
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--surface-2);
}
.shot img { width: 100%; height: 100%; object-fit: cover; transition: filter .4s; }
.shot.scanning img { filter: saturate(.6) brightness(.8); }

.frame i {
  position: absolute;
  width: 26px;
  height: 26px;
  border: 3px solid var(--accent);
  opacity: 0;
  transition: opacity .3s;
}
.scanning .frame i { opacity: 1; animation: pulse 1.6s ease-in-out infinite; }
.frame i:nth-child(1) { top: 12px; left: 12px; border-right: none; border-bottom: none; }
.frame i:nth-child(2) { top: 12px; right: 12px; border-left: none; border-bottom: none; }
.frame i:nth-child(3) { bottom: 12px; left: 12px; border-right: none; border-top: none; }
.frame i:nth-child(4) { bottom: 12px; right: 12px; border-left: none; border-top: none; }
@keyframes pulse { 50% { transform: scale(.88); } }

.beam {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 30%;
  opacity: 0;
  background: linear-gradient(to bottom, transparent, rgba(0, 240, 255, .28) 85%, var(--cyan));
  border-bottom: 2px solid var(--cyan);
  box-shadow: 0 6px 18px rgba(0, 240, 255, .5);
}
.scanning .beam { opacity: 1; animation: sweep 2.2s cubic-bezier(.45, 0, .55, 1) infinite alternate; }
@keyframes sweep { from { transform: translateY(-100%); } to { transform: translateY(333%); } }

/* ====== Этапы ====== */
.status { display: grid; gap: 12px; }
.phrase { margin: 0; font-size: 17px; font-weight: 650; min-height: 1.4em; }
.dots b { animation: blink 1.2s infinite; font-weight: inherit; }
.dots b:nth-child(2) { animation-delay: .2s; }
.dots b:nth-child(3) { animation-delay: .4s; }
@keyframes blink { 0%, 100% { opacity: .2; } 40% { opacity: 1; } }
.phrase-enter-active, .phrase-leave-active { transition: opacity .25s, transform .25s var(--ease); }
.phrase-enter-from { opacity: 0; transform: translateY(8px); }
.phrase-leave-to { opacity: 0; transform: translateY(-8px); }

.bar { height: 8px; border-radius: 99px; background: var(--surface-3); overflow: hidden; }
.bar-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--accent), var(--accent-hot));
  box-shadow: 0 0 12px rgba(252, 238, 10, .5);
  transition: width .4s linear;
}
.eta { margin: -4px 0 0; color: var(--muted); font-size: 13px; text-align: right; }

/* ====== Итог ====== */
.title { margin: 0; font-size: 17px; font-weight: 650; }
.hint { margin: -4px 0 0; color: var(--muted); font-size: 13.5px; line-height: 1.5; }
.buttons { display: grid; gap: 10px; }
.detail { margin: -4px 0 0; color: var(--faint); font-size: 11.5px; line-height: 1.4; word-break: break-word; white-space: pre-line; user-select: text; }
label.btn { cursor: pointer; }
.existing {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border-radius: 12px;
  background: var(--surface-2);
}
.existing img { width: 64px; height: 64px; border-radius: 10px; object-fit: cover; }
.existing div { display: grid; gap: 2px; }
.existing span { color: var(--muted); font-size: 13px; }
</style>
