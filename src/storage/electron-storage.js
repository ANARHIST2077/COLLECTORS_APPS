// Хранилище для Electron: сама работа с диском — в main-процессе (main-storage.js),
// сюда она приходит через preload.js. Для Android — capacitor-storage.js с теми же функциями.
import { isUrl } from '../core/images.js';

const bridge = window.hwStorage;

export async function init() {}

// Коллекция: { kind: 'v2' | 'legacy', data } или null, если данных ещё нет
export function loadData() {
  return bridge.loadData();
}

export function saveData(data) {
  return bridge.saveData(data);
}

// Настройки устройства (доступ к GitHub для синхронизации)
export function loadSettings() {
  return bridge.loadSettings();
}

export function saveSettings(settings) {
  return bridge.saveSettings(settings);
}

// Копия коллекции перед заменой версией с сервера (collection.prev.json)
export function saveCollectionBackup(data) {
  return bridge.saveCollectionBackup(data);
}

export function hasImage(name) {
  return bridge.hasImage(name);
}

// Сохраняет фото (data URL, file:// или ссылка) в папку images, возвращает имя файла или null
export function storeImage(src) {
  return bridge.storeImage(src);
}

// Скачивает картинку по https-ссылке в images (в main-процессе — без ограничений CORS), имя файла или null
export async function downloadImage(url) {
  return /^https:\/\//.test(url) ? bridge.storeImage(url) : null;
}

// ====== Распознавание через Google ======
export function copyText(text) {
  return bridge.copyText(text);
}

export function readText() {
  return bridge.readText();
}

// Фото в буфер обмена — чтобы вставить его в Google через Ctrl+V
export function copyImage(dataUrl) {
  return bridge.copyImage(dataUrl);
}

// Google Lens в браузере с уже загруженным фото (base64 JPEG)
export function openImageSearch(base64) {
  return bridge.openLens(base64);
}

// Адрес для <img>: имя файла превращается в путь к папке images, ссылки остаются как есть
export function getImageUrl(ref) {
  return isUrl(ref) ? ref : bridge.imagesBaseUrl + ref;
}

// Фото в виде data URL — для экспорта
export function readImageAsDataUrl(ref) {
  return bridge.readImageAsDataUrl(ref);
}

// Выгрузка: обычное «скачивание» файла
export async function exportFile(fileName, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

// Копия старых данных перед миграцией, возвращает имя папки бэкапа
export function backupLegacyData() {
  return bridge.backupLegacyData();
}

// Переносит неиспользуемые фото в папку бэкапа, возвращает их количество
export function moveUnusedImagesToBackup(usedNames, backupName) {
  return bridge.moveUnusedImagesToBackup(usedNames, backupName);
}
