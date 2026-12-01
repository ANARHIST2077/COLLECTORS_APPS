<script setup>
// Настройки → Распознавание по фото: режим (через Google в браузере или Gemini API) и ключ для API
import { ref, onMounted } from 'vue';
import { KeyRound, ExternalLink } from 'lucide-vue-next';
import { loadAiKey, saveAiKey, loadRecognizeMode, saveRecognizeMode } from '../recognize.js';
import { toast } from '../composables/toast.js';

const KEY_URL = 'https://aistudio.google.com/apikey';

const mode = ref('google');
const key = ref('');
const configured = ref(false);
const editing = ref(false);
const error = ref('');

onMounted(async () => {
  mode.value = await loadRecognizeMode();
  key.value = await loadAiKey();
  configured.value = !!key.value;
  editing.value = !configured.value;
});

async function onMode(value) {
  mode.value = value;
  await saveRecognizeMode(value);
}

async function onSave() {
  const k = key.value.trim();
  if (!k) { error.value = 'Вставьте ключ'; return; }
  if (/\s/.test(k) || k.length < 20) { error.value = 'Похоже, ключ скопирован не целиком'; return; }
  error.value = '';
  await saveAiKey(k);
  key.value = k;
  configured.value = true;
  editing.value = false;
  toast('Ключ сохранён');
}
</script>

<template>
  <section class="panel">
    <h2>Распознавание по фото</h2>
    <p>Сфотографируйте машинку — приложение узнает модель, производителя и год и предложит готовую карточку.</p>

    <div class="modes" role="radiogroup" aria-label="Режим распознавания">
      <button type="button" class="mode" :class="{ on: mode === 'google' }" role="radio" :aria-checked="mode === 'google'" @click="onMode('google')">
        <strong>Через Google</strong>
        <span>Бесплатно, без ключа. Фото откроется в Google Lens — вставьте готовый запрос и скопируйте ответ</span>
      </button>
      <button type="button" class="mode" :class="{ on: mode === 'api' }" role="radio" :aria-checked="mode === 'api'" @click="onMode('api')">
        <strong>Автоматически</strong>
        <span>Через Gemini API — нужен ключ, который работает в вашем регионе</span>
      </button>
    </div>

    <template v-if="mode === 'api'">
      <template v-if="!editing">
        <div class="state">Ключ Gemini добавлен</div>
        <button class="link-btn" @click="editing = true">Изменить ключ</button>
      </template>

      <form v-else class="key-form" @submit.prevent="onSave">
        <label class="field">
          <span>Ключ Gemini API</span>
          <input v-model="key" class="input" type="password" placeholder="AIza…" autocomplete="off" spellcheck="false" />
        </label>
        <p v-if="error" class="form-error">{{ error }}</p>
        <p class="hint">
          Ключ создаётся на сайте Google AI Studio («Create API key») и хранится только на этом устройстве.
          Снимки отправляются в Google; на бесплатном тарифе Google может использовать запросы для улучшения своих сервисов.
        </p>
        <a class="btn" :href="KEY_URL" target="_blank" rel="noopener"><ExternalLink />Получить ключ</a>
        <div class="buttons">
          <button type="submit" class="btn btn-primary"><KeyRound />Сохранить ключ</button>
          <button v-if="configured" type="button" class="btn btn-ghost" @click="editing = false">Отмена</button>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.panel { padding: 18px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--border); }
h2 { margin: 0 0 8px; font-size: 16px; }
p { margin: 0 0 14px; color: var(--muted); line-height: 1.5; }
.modes { display: grid; gap: 8px; margin-bottom: 14px; }
@media (min-width: 560px) { .modes { grid-template-columns: 1fr 1fr; } }
.mode {
  display: grid;
  gap: 4px;
  padding: 12px 14px;
  border: none;
  border-radius: 12px;
  background: var(--surface-2);
  box-shadow: inset 0 0 0 1px var(--border);
  color: var(--text);
  text-align: left;
  transition: box-shadow .2s, background .2s;
}
.mode span { color: var(--muted); font-size: 12.5px; line-height: 1.4; }
.mode.on { background: rgba(0, 240, 255, .08); box-shadow: inset 0 0 0 1.5px var(--cyan); }
.mode.on strong { color: var(--cyan); }
.modes + * { margin-top: 0; }
.state {
  padding: 10px 14px;
  border-radius: 12px;
  background: rgba(0, 240, 255, .08);
  color: var(--cyan);
  font-size: 13.5px;
  font-weight: 600;
}
.key-form { display: grid; gap: 12px; }
.key-form .btn { text-decoration: none; }
.hint { margin: 0; font-size: 12.5px; }
.form-error { margin: 0; color: var(--danger); font-size: 13px; }
.buttons { display: grid; gap: 10px; }
@media (min-width: 560px) { .buttons { grid-template-columns: 1fr 1fr; } }
.link-btn {
  margin-top: 12px;
  padding: 0;
  border: none;
  background: none;
  color: var(--muted);
  font-size: 13px;
  text-decoration: underline;
}
</style>
