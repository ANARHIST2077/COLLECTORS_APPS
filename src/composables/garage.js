// Открытая вкладка гаража: 'all' | 'years' | 'favorites' | 'trade'.
// Общая для экрана гаража, формы и распознавания: на вкладке «На обмен» новые машинки сразу попадают в этот список.
import { ref } from 'vue';

export const garageMode = ref('all');
