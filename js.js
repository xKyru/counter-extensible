let timeLeft = 0; // En segundos
let isPaused = true;
let timerInterval = null;
let lastTickTime = Date.now();
let lastSavedAt = 0;
let fieldData = {};
let prevConfigSignature = null;
let widgetLoadDebounceTimer = null;
let lastKnownGoodState = null;
  let recentBulkGifts = {};

// Clave estrictamente alfanumérica según SE_API.store
const STORAGE_KEY = 'seExtensibleTimerV1';

function isFieldTrue(val) {
  return val === true || String(val).toLowerCase() === 'true';
}

function getInitialSeconds() {
  const initHours = Number(fieldData.initialHours) || 0;
  const initMinutes = Number(fieldData.initialMinutes) || 0;
  return (initHours * 3600) + (initMinutes * 60);
}

function getConfigSignature(fd) {
  return [
    Number(fd.initialHours) || 0,
    Number(fd.initialMinutes) || 0,
    isFieldTrue(fd.startPaused)
  ].join('|');
}

function hasStoreSet() {
  return typeof SE_API !== 'undefined' && SE_API && SE_API.store && typeof SE_API.store.set === 'function';
}

function hasStoreGet() {
  return typeof SE_API !== 'undefined' && SE_API && SE_API.store && typeof SE_API.store.get === 'function';
}

function readMemoryBackup() {
  try {
    const backup = window.__seTimerBackup;
    if (backup && typeof backup.timeLeft === 'number' && !Number.isNaN(backup.timeLeft)) {
      return backup;
    }
  } catch (_) {}
  return null;
}

function writeMemoryBackup(payload) {
  try {
    window.__seTimerBackup = payload;
  } catch (_) {}
}

let hasLoadedStore = false;
let storeLoadSeq = 0;

function saveState(force = false) {
  if (!hasLoadedStore && !force) return;

  const payload = {
    timeLeft: Math.max(0, Number(timeLeft) || 0),
    isPaused: Boolean(isPaused),
    updatedAt: Date.now()
  };
  lastSavedAt = Date.now();
  lastKnownGoodState = payload;
  writeMemoryBackup(payload);

  if (hasStoreSet()) {
    try {
      const res = SE_API.store.set(STORAGE_KEY, payload);
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } catch (_) {}
  }
}

window.addEventListener('pagehide', function () {
  if (hasLoadedStore && timeLeft > 0) {
    saveState(true);
  }
});

// Inicialización con debounce para evitar carreras al teclear rápido en FIELDS
window.addEventListener('onWidgetLoad', function (obj) {
  const incomingFieldData = (obj && obj.detail && obj.detail.fieldData) || {};
  const currentSeq = ++storeLoadSeq;

  if (widgetLoadDebounceTimer) {
    clearTimeout(widgetLoadDebounceTimer);
  }

  widgetLoadDebounceTimer = setTimeout(function () {
    if (currentSeq !== storeLoadSeq) return;

    fieldData = incomingFieldData;
    const currentSignature = getConfigSignature(fieldData);
    const generalConfigChanged =
      prevConfigSignature !== null && prevConfigSignature !== currentSignature;

    const storePromise = hasStoreGet()
      ? Promise.resolve().then(() => SE_API.store.get(STORAGE_KEY)).catch(() => null)
      : Promise.resolve(null);

    storePromise.then(savedData => {
      if (currentSeq !== storeLoadSeq) return;

      const memBackup = readMemoryBackup();
      const candidates = [savedData, lastKnownGoodState, memBackup].filter(
        item => item && typeof item.timeLeft === 'number' && !Number.isNaN(item.timeLeft)
      );

      candidates.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const bestSaved = candidates[0] || null;

      if (generalConfigChanged) {
        timeLeft = getInitialSeconds();
        isPaused = isFieldTrue(fieldData.startPaused);
        prevConfigSignature = currentSignature;
        hasLoadedStore = true;
        saveState(true);
      } else if (bestSaved) {
        timeLeft = Math.max(0, bestSaved.timeLeft);
        isPaused = bestSaved.isPaused !== undefined
          ? Boolean(bestSaved.isPaused)
          : isFieldTrue(fieldData.startPaused);
        prevConfigSignature = currentSignature;
        hasLoadedStore = true;
      } else if (!hasLoadedStore) {
        timeLeft = getInitialSeconds();
        isPaused = isFieldTrue(fieldData.startPaused);
        prevConfigSignature = currentSignature;
        hasLoadedStore = true;
      } else {
        prevConfigSignature = currentSignature;
      }

      updateDisplay();
      startLoop();
    });
  }, 600);
});

// Escuchar botones de control manual y eventos en StreamElements
window.addEventListener('onEventReceived', function (obj) {
  if (!obj || !obj.detail) return;

  const listener = obj.detail.listener;
  const event = obj.detail.event || {};

  // Ignorar el eco de actualización de nuestra propia store
  if (listener === 'kvstore:update') return;

  // 1. Controles desde el panel de Fields (Botones)
  const buttonId =
    (listener === 'widget-button' || listener === 'event:buttonClick')
      ? (event.field || event.value || event.name || obj.detail.field)
      : (listener === 'event:test' && (event.field || event.value)
          ? (event.field || event.value)
          : null);

  if (buttonId) {
    if (buttonId === 'btnToggle') {
      isPaused = !isPaused;
      saveState(true);
      updateDisplay();
    } else if (buttonId === 'btnReset') {
      timeLeft = getInitialSeconds();
      isPaused = isFieldTrue(fieldData.startPaused);
      prevConfigSignature = getConfigSignature(fieldData);
      saveState(true);
      updateDisplay();
    } else if (buttonId === 'btnAddTest') {
      addTime(60, true); // Añade 1 minuto de prueba y fuerza guardado
    }
    return;
  }

  // 2. Comandos de Chat (Solo Broadcaster y Moderadores)
  if (listener === 'message') {
    const data = event.data || {};
    const tags = data.tags || {};
    const badges = String(tags.badges || '');
    const isMod = tags.mod === '1' || badges.includes('broadcaster');
    if (!isMod || typeof data.text !== 'string') return;

    const text = data.text.trim();
    const args = text.split(/\s+/);

    if (args[0] === '!subtime' || args[0] === '!ext') {
      const action = args[1] ? args[1].toLowerCase() : '';
      let shouldSave = false;

      if (action === 'start' || action === 'resume') {
        isPaused = false;
        shouldSave = true;
      } else if (action === 'pause' || action === 'stop') {
        isPaused = true;
        shouldSave = true;
      } else if (action === 'add' && !isNaN(args[2])) {
        addTime(parseInt(args[2], 10) * 60, true);
      } else if (action === 'sub' && !isNaN(args[2])) {
        addTime(-parseInt(args[2], 10) * 60, true);
      } else if (action === 'set' && !isNaN(args[2])) {
        timeLeft = Math.max(0, parseInt(args[2], 10) * 60);
        shouldSave = true;
      }

      if (shouldSave) {
        saveState(true);
      }
      updateDisplay();
    }
    return;
  }

  // Si está pausado y la opción de sumar en pausa está desactivada, ignorar alertas
  if (isPaused && !isFieldTrue(fieldData.addWhilePaused)) return;

  // Detectar canjes de la tienda de StreamElements (incluso si listener llega como undefined)
  const isStoreRedemption =
    listener === 'redemption-latest' ||
    listener === 'store-redemption-latest' ||
    (!listener && event.item && typeof event.item === 'object' && event.redeemer);

  if (isStoreRedemption) {
    const itemName = String(
      (event.item && typeof event.item === 'object' ? event.item.name : event.item) ||
      event.redemption ||
      (event.data && (event.data.item || event.data.name)) ||
      ''
    ).toLowerCase();

    const targetItem = String(fieldData.storeItemName || '').toLowerCase().trim();

    if (targetItem === '' || itemName.includes(targetItem)) {
      const storeMins = Number(fieldData.storeItemSeconds) || 0;
      if (storeMins > 0) {
        addTime(Math.round(storeMins * 60), true);
      }
    }
    return;
  }

  // 3. Eventos de StreamElements (Alertas)
  let secondsToAdd = 0;

  switch (listener) {
    case 'subscriber-latest': {
      const tier = String(event.tier || '1000');
      let subMultiplier = 1;
      if (tier === '2000') subMultiplier = Number(fieldData.tier2Multiplier) || 1;
      if (tier === '3000') subMultiplier = Number(fieldData.tier3Multiplier) || 1;

      const minutesPerGiftSub = Number(fieldData.subGiftMinutes) || Number(fieldData.subGiftSeconds) || 0;
      const minutesPerNormalSub = Number(fieldData.subMinutes) || Number(fieldData.subSeconds) || 0;

      const now = Date.now();
      const senderKey = String(event.sender || event.name || 'anon').toLowerCase();

      // 1. Si es el evento masivo (community gift), sumamos todo de golpe
      //    y registramos cuántas subs individuales "sobrantes" ignorar de este sender
      if (event.bulkGifted === true) {
        const giftCount = Number(event.amount) || 1;
        recentBulkGifts[senderKey] = {
          remaining: giftCount,
          expiresAt: now + 15000 // 15 segundos de margen
        };
        secondsToAdd = giftCount * minutesPerGiftSub * 60 * subMultiplier;
        break;
      }

      // 2. Si es una sub regalada individual que pertenece a un community gift recién sumado, la ignoramos
      const isGifted = Boolean(event.gifted);
      if (isGifted) {
        const bulkEntry = recentBulkGifts[senderKey];
        if (bulkEntry && bulkEntry.expiresAt > now && bulkEntry.remaining > 0) {
          bulkEntry.remaining -= 1;
          if (bulkEntry.remaining <= 0) {
            delete recentBulkGifts[senderKey];
          }
          break;
        }
      }

      // 3. Sub normal o sub regalada suelta (no parte de un community gift)
      const minutesPerSub = isGifted ? minutesPerGiftSub : minutesPerNormalSub;
      secondsToAdd = minutesPerSub * 60 * subMultiplier;
      break;
    }

    case 'cheer-latest':
      if (Number(fieldData.bitsAmount) > 0 && Number(event.amount) >= Number(fieldData.bitsMin)) {
        const blocks = Math.floor(Number(event.amount) / Number(fieldData.bitsAmount));
        secondsToAdd = blocks * (Number(fieldData.bitsSeconds) * 60);
      }
      break;

    case 'tip-latest':
      if (Number(fieldData.tipAmount) > 0 && Number(event.amount) >= Number(fieldData.tipMin)) {
        const blocks = Math.floor(Number(event.amount) / Number(fieldData.tipAmount));
        secondsToAdd = blocks * (Number(fieldData.tipSeconds) * 60);
      }
      break;

    case 'raid-latest':
      if (Number(event.amount) >= Number(fieldData.raidMinViewers)) {
        secondsToAdd = (Number(fieldData.raidBaseSeconds) * 60) + (Number(event.amount) * Number(fieldData.raidPerViewerSeconds));
      }
      break;
  }

  if (secondsToAdd > 0) {
    addTime(Math.round(secondsToAdd), true);
  }
});

// Funciones auxiliares
function addTime(seconds, forceSave = false) {
  timeLeft = Math.max(0, timeLeft + seconds);
  saveState(forceSave);
  updateDisplay();
  showPopup(seconds);
}

function showPopup(seconds) {
  const popup = document.getElementById('added-time-popup');
  if (!popup) return;

  const sign = seconds >= 0 ? '+' : '-';
  const absSec = Math.abs(seconds);
  const mins = Math.floor(absSec / 60);
  const secs = absSec % 60;

  popup.textContent = `${sign}${mins}m ${secs > 0 ? secs + 's' : ''}`.trim();
  popup.classList.remove('show');
  void popup.offsetWidth;
  popup.classList.add('show');

  setTimeout(() => {
    popup.classList.remove('show');
  }, 3000);
}

function startLoop() {
  if (timerInterval) clearInterval(timerInterval);
  lastTickTime = Date.now();

  timerInterval = setInterval(() => {
    const now = Date.now();
    const elapsedSeconds = Math.floor((now - lastTickTime) / 1000);

    if (elapsedSeconds >= 1) {
      lastTickTime += elapsedSeconds * 1000;

      if (!isPaused && timeLeft > 0) {
        timeLeft = Math.max(0, timeLeft - elapsedSeconds);
        updateDisplay();
        if (!lastSavedAt || (now - lastSavedAt) >= 5000) {
          saveState();
        }
      }
    }
  }, 250);
}

function updateDisplay() {
  const timerEl = document.getElementById('timer');
  if (!timerEl) return;

  const hours = Math.floor(timeLeft / 3600);
  const minutes = Math.floor((timeLeft % 3600) / 60);
  const seconds = timeLeft % 60;

  const formatted = [
    hours.toString().padStart(2, '0'),
    minutes.toString().padStart(2, '0'),
    seconds.toString().padStart(2, '0')
  ].join(':');

  timerEl.textContent = formatted;

  if (isPaused) {
    timerEl.classList.add('timer-paused');
  } else {
    timerEl.classList.remove('timer-paused');
  }
}
