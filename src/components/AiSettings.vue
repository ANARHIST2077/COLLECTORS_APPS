<script setup>
// Настройки → Распознавание по фото: ключ Gemini API (хранится только на этом устройстве)
import { ref, onMounted } from 'vue';
import { KeyRound, ExternalLink } from 'lucide-vue-next';
import { loadAiKey, saveAiKey } from '../recognize.js';
import { toast } from '../composables/toast.js';

const KEY_URL = 'https://aistudio.google.com/apikey';

const key = ref('');
const configured = ref(false);
const editing = ref(false);
const error = ref('');

onMounted(async () => {
  key.value = await loadAiKey();
  configured.value = !!key.value;
  editing.value = !configured.value;
});

async function onSave() {
  const k = key.value.trim();
  if (!k) { error.value = 'Вставьте ключ'; return; }
  if (/\s/.test(k) || k.length < 20) { error.value = 'Похоже, ключ скопирован не целиком'; return; }
  error.value = '';
  await saveAiKey(k);
  key.value = k;
  configured.value = true;
  editing.value = false;
  toast('Ключ сохранён — кнопка распознавания в Гараже');
}
</script>

<template>
  <section class="panel">
    <h2>Распознавание по фото</h2>
    <p>
      Сфотографируйте машинку — Gemini от Google найдёт модель, производителя, год и фото,
      а приложение предложит готовую карточку.
    </p>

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
        Ключ бесплатный: войдите на сайт Google AI Studio своим Google-аккаунтом и нажмите «Create API key».
        Ключ хранится только на этом устройстве. Снимки отправляются в Google; на бесплатном тарифе
        Google может использовать запросы для улучшения своих сервисов.
      </p>
      <a class="btn" :href="KEY_URL" target="_blank" rel="noopener"><ExternalLink />Получить ключ</a>
      <div class="buttons">
        <button type="submit" class="btn btn-primary"><KeyRound />Сохранить ключ</button>
        <button v-if="configured" type="button" class="btn btn-ghost" @click="editing = false">Отмена</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.panel { padding: 18px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--border); }
h2 { margin: 0 0 8px; font-size: 16px; }
p { margin: 0 0 14px; color: var(--muted); line-height: 1.5; }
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
