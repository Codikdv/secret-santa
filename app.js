/**
 * Главный контроллер интерфейса SECRET SANTA.
 * Связывает модули auth, rooms, wishlist, draw и управляет представлениями,
 * анимацией снега, уведомлениями, модальными окнами и обработкой ссылок ?room=CODE.
 */

import { isFirebaseConfigured } from "./firebase.js";
import { ensureSignedIn, waitForAuthState, getCurrentUid } from "./auth.js";
import {
  normalizeRoomCode,
  buildInviteLink,
  getRoom,
  getParticipant,
  createRoom,
  joinRoom,
  subscribeRoom,
  subscribeParticipants,
} from "./rooms.js";
import {
  addWishItem,
  updateWishItem,
  deleteWishItem,
  subscribeWishlist,
} from "./wishlist.js";
import {
  triggerServerDraw,
  triggerResetDraw,
  subscribeMyAssignment,
} from "./draw.js";

const LAST_ROOM_STORAGE_KEY = "secret_santa_last_room";

const state = {
  currentView: "home",
  activeTab: "overview",
  user: null,
  roomCode: null,
  roomData: null,
  participants: [],
  myParticipant: null,
  myWishlist: [],
  myAssignment: null,
  recipientWishlist: [],
  recipientWishlistOpen: false,
  confirmAction: null,
  unsubs: {
    room: null,
    participants: null,
    myWishlist: null,
    assignment: null,
    recipientWishlist: null,
  },
};

/* =========================================================
   УТИЛИТЫ UI
   ========================================================= */

function el(id) {
  return document.getElementById(id);
}

function showLoading(text = "Загрузка...") {
  el("loading-text").textContent = text;
  el("loading-overlay").classList.remove("hidden");
}

function hideLoading() {
  el("loading-overlay").classList.add("hidden");
}

function showToast(message, type = "info", duration = 4000) {
  const container = el("toast-container");
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(8px)";
    toast.style.transition = "opacity 0.25s ease, transform 0.25s ease";
    setTimeout(() => toast.remove(), 260);
  }, duration);
}

function openConfirmModal({ title, text, confirmLabel = "Подтвердить", onConfirm }) {
  el("confirm-modal-title").textContent = title;
  el("confirm-modal-text").textContent = text;
  el("btn-modal-confirm").textContent = confirmLabel;
  state.confirmAction = onConfirm;
  el("confirm-modal").classList.remove("hidden");
}

function closeConfirmModal() {
  state.confirmAction = null;
  el("confirm-modal").classList.add("hidden");
}

function friendlyErrorMessage(err) {
  if (!err) return "Произошла неизвестная ошибка. Попробуйте ещё раз.";
  const code = err.code || "";

  if (code === "app/firebase-not-configured") {
    return "Firebase ещё не настроен. Вставьте ваш конфиг в файл js/firebase.js.";
  }
  if (code === "permission-denied" || code === "firestore/permission-denied") {
    return "Недостаточно прав доступа для выполнения этого действия.";
  }
  if (code === "auth/operation-not-allowed") {
    return "Включите Anonymous Authentication в консоли Firebase (Authentication → Sign-in method).";
  }
  if (code === "auth/network-request-failed" || code === "unavailable") {
    return "Нет связи с сервером Firebase. Проверьте интернет-соединение.";
  }
  if (code === "functions/not-found") {
    return "Функция жеребьёвки не найдена. Разверните Cloud Functions командой firebase deploy --only functions.";
  }
  if (code === "functions/failed-precondition" || code === "failed-precondition") {
    return err.message || "Условия для запуска жеребьёвки не выполнены.";
  }
  if (code === "functions/permission-denied") {
    return err.message || "Только организатор может выполнить это действие.";
  }
  if (code === "functions/internal") {
    return "Ошибка сервера Cloud Functions. Проверьте логи в Firebase Console.";
  }
  return err.message || "Что-то пошло не так. Попробуйте ещё раз.";
}

async function copyToClipboard(text, successMsg) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    showToast(successMsg, "success");
  } catch {
    showToast("Не удалось скопировать автоматически. Скопируйте вручную.", "error");
  }
}

function formatDateRu(isoDate) {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.split("-");
  if (!y || !m || !d) return isoDate;
  const months = [
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря",
  ];
  const monthName = months[Number(m) - 1] || m;
  return `${Number(d)} ${monthName} ${y}`;
}

function getInitial(name) {
  const trimmed = String(name || "").trim();
  return trimmed ? trimmed[0].toUpperCase() : "?";
}

function setUrlRoomParam(roomCode) {
  const url = new URL(window.location.href);
  if (roomCode) {
    url.searchParams.set("room", normalizeRoomCode(roomCode));
  } else {
    url.searchParams.delete("room");
  }
  window.history.replaceState({}, "", url.toString());
}

/* =========================================================
   НАВИГАЦИЯ МЕЖДУ ЭКРАНАМИ И ВКЛАДКАМИ
   ========================================================= */

function showView(viewName) {
  state.currentView = viewName;
  document.querySelectorAll(".view").forEach((section) => {
    section.classList.toggle("active", section.id === `view-${viewName}`);
  });

  el("btn-back-home").classList.toggle("hidden", viewName === "home" || viewName === "room");
  el("btn-leave-view").classList.toggle("hidden", viewName !== "room");

  window.scrollTo({ top: 0, behavior: "smooth" });
}

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".room-tab").forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
}

function updateUserPill() {
  const pill = el("user-pill");
  const nameEl = el("user-pill-name");
  if (state.myParticipant?.name) {
    nameEl.textContent = state.myParticipant.name;
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }
}

/* =========================================================
   ОЧИСТКА ПОДПИСОК
   ========================================================= */

function clearUnsub(key) {
  if (typeof state.unsubs[key] === "function") {
    state.unsubs[key]();
    state.unsubs[key] = null;
  }
}

function clearAllUnsubs() {
  Object.keys(state.unsubs).forEach((k) => clearUnsub(k));
}

function leaveRoomView() {
  clearAllUnsubs();
  state.roomCode = null;
  state.roomData = null;
  state.participants = [];
  state.myParticipant = null;
  state.myWishlist = [];
  state.myAssignment = null;
  state.recipientWishlist = [];
  state.recipientWishlistOpen = false;
  resetWishForm();
  updateUserPill();
  setUrlRoomParam(null);
  showView("home");
}

/* =========================================================
   ВХОД В КОМНАТУ И ПОДПИСКИ FIRESTORE
   ========================================================= */

function enterRoom(roomCode) {
  clearAllUnsubs();
  const code = normalizeRoomCode(roomCode);
  state.roomCode = code;
  state.recipientWishlistOpen = false;
  el("recipient-wishlist-section").classList.add("hidden");
  el("btn-toggle-recipient-wishlist").textContent = "🎁 Посмотреть вишлист";

  localStorage.setItem(LAST_ROOM_STORAGE_KEY, code);
  setUrlRoomParam(code);
  switchTab("overview");
  showView("room");

  const uid = getCurrentUid();

  // 1. Подписка на данные комнаты
  state.unsubs.room = subscribeRoom(
    code,
    (room) => {
      if (!room) {
        showToast("Комната не найдена или была удалена.", "error");
        leaveRoomView();
        return;
      }
      state.roomData = room;
      renderRoomBanner();
      renderDrawPanel();
      renderResultSection();
    },
    (err) => showToast(friendlyErrorMessage(err), "error")
  );

  // 2. Подписка на список участников
  state.unsubs.participants = subscribeParticipants(
    code,
    (list) => {
      state.participants = list;
      state.myParticipant = list.find((p) => p.uid === uid) || null;
      updateUserPill();
      renderRoomBanner();
      renderDrawPanel();
      renderParticipants();
    },
    (err) => showToast(friendlyErrorMessage(err), "error")
  );

  // 3. Подписка на мой личный вишлист
  state.unsubs.myWishlist = subscribeWishlist(
    code,
    uid,
    (items) => {
      state.myWishlist = items;
      renderMyWishlist();
    },
    (err) => showToast(friendlyErrorMessage(err), "error")
  );

  // 4. Подписка на мой приватный результат жеребьёвки
  state.unsubs.assignment = subscribeMyAssignment(
    code,
    uid,
    (assignment) => {
      const prevRecipient = state.myAssignment?.recipientUid || null;
      state.myAssignment = assignment;
      renderResultSection();

      const nextRecipient = assignment?.recipientUid || null;
      if (nextRecipient !== prevRecipient) {
        clearUnsub("recipientWishlist");
        state.recipientWishlist = [];
        renderRecipientWishlist();

        if (nextRecipient) {
          state.unsubs.recipientWishlist = subscribeWishlist(
            code,
            nextRecipient,
            (items) => {
              state.recipientWishlist = items;
              renderRecipientWishlist();
            },
            (err) => {
              console.warn("Ошибка загрузки вишлиста получателя:", err);
            }
          );
        }
      }
    },
    (err) => {
      console.warn("Ошибка подписки на назначение:", err);
    }
  );
}

/* =========================================================
   РЕНДЕРИНГ КОМНАТЫ
   ========================================================= */

function renderRoomBanner() {
  const room = state.roomData;
  if (!room) return;

  const uid = getCurrentUid();
  const isHost = room.hostUid === uid;
  const isDrawn = room.status === "drawn";

  el("room-title").textContent = room.name || "Комната Тайного Санты";
  el("room-code-display").textContent = room.code || state.roomCode || "------";

  const statusBadge = el("room-status-badge");
  statusBadge.className = `status-badge ${isDrawn ? "status-drawn" : "status-waiting"}`;
  statusBadge.textContent = isDrawn ? "✨ Жеребьёвка проведена" : "⏳ Ожидание жеребьёвки";

  el("room-host-badge").classList.toggle("hidden", !isHost);

  const metaParts = [];
  const count = state.participants.length || room.participantCount || 0;
  metaParts.push(
    room.maxParticipants
      ? `👥 ${count} из ${room.maxParticipants} участников`
      : `👥 ${count} участников`
  );
  if (room.budget) {
    metaParts.push(`💰 Бюджет: ${room.budget}`);
  }
  if (room.exchangeDate) {
    metaParts.push(`📅 Обмен: ${formatDateRu(room.exchangeDate)}`);
  }

  const metaContainer = el("room-meta");
  metaContainer.innerHTML = "";
  metaParts.forEach((text) => {
    const span = document.createElement("span");
    span.textContent = text;
    metaContainer.appendChild(span);
  });
}

function renderDrawPanel() {
  const room = state.roomData;
  if (!room) return;

  const uid = getCurrentUid();
  const isHost = room.hostUid === uid;
  const isDrawn = room.status === "drawn";
  const count = state.participants.length || room.participantCount || 0;

  el("draw-waiting-state").classList.toggle("hidden", isDrawn);
  el("draw-done-state").classList.toggle("hidden", !isDrawn);

  if (!isDrawn) {
    el("draw-participant-count").textContent = `${count} / 3 мин.`;
    const pct = Math.min(100, Math.round((count / 3) * 100));
    el("draw-progress-fill").style.width = `${pct}%`;

    el("host-draw-controls").classList.toggle("hidden", !isHost);
    el("member-waiting-note").classList.toggle("hidden", isHost);

    const drawBtn = el("btn-run-draw");
    drawBtn.disabled = count < 3;
    drawBtn.textContent =
      count < 3
        ? `🎅 Нужно ещё ${3 - count} участн.`
        : "🎅 Запустить жеребьёвку";
  } else {
    el("host-reset-controls").classList.toggle("hidden", !isHost);
  }
}

function renderParticipants() {
  const listEl = el("participants-list");
  const count = state.participants.length;
  el("participants-count-pill").textContent = String(count);

  listEl.innerHTML = "";
  if (count === 0) {
    const empty = document.createElement("li");
    empty.className = "empty-inline";
    empty.textContent = "Пока никого нет. Поделитесь ссылкой приглашения!";
    listEl.appendChild(empty);
    return;
  }

  const uid = getCurrentUid();

  state.participants.forEach((p, index) => {
    const li = document.createElement("li");
    li.className = "participant-item";

    const main = document.createElement("div");
    main.className = "participant-main";

    const avatar = document.createElement("div");
    avatar.className = `avatar ${index % 2 === 1 ? "avatar-alt" : ""}`;
    avatar.textContent = getInitial(p.name);

    const info = document.createElement("div");
    info.className = "participant-info";

    const nameRow = document.createElement("div");
    nameRow.className = "participant-name";
    const nameText = document.createElement("span");
    nameText.textContent = p.name || "Участник";
    nameRow.appendChild(nameText);

    if (p.uid === uid) {
      const youTag = document.createElement("span");
      youTag.className = "you-tag";
      youTag.textContent = "Вы";
      nameRow.appendChild(youTag);
    }

    const role = document.createElement("div");
    role.className = "participant-role";
    role.textContent = p.isHost ? "👑 Организатор" : "Участник";

    info.appendChild(nameRow);
    info.appendChild(role);

    main.appendChild(avatar);
    main.appendChild(info);

    const status = document.createElement("span");
    status.className = "participant-status";
    status.textContent = p.hasWishlist ? "🎁 Есть вишлист" : "✓ В комнате";

    li.appendChild(main);
    li.appendChild(status);
    listEl.appendChild(li);
  });
}

function buildWishCard(item, { editable = false } = {}) {
  const card = document.createElement("article");
  card.className = "wish-card";

  const top = document.createElement("div");
  top.className = "wish-card-top";

  const title = document.createElement("h4");
  title.className = "wish-title";
  title.textContent = item.title || "Подарок";
  top.appendChild(title);

  if (item.price) {
    const price = document.createElement("span");
    price.className = "wish-price";
    price.textContent = item.price;
    top.appendChild(price);
  }

  card.appendChild(top);

  if (item.description) {
    const desc = document.createElement("p");
    desc.className = "wish-desc";
    desc.textContent = item.description;
    card.appendChild(desc);
  }

  const footer = document.createElement("div");
  footer.className = "wish-footer";

  if (item.url) {
    const link = document.createElement("a");
    link.className = "wish-link";
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "🔗 Открыть товар ↗";
    footer.appendChild(link);
  } else {
    footer.appendChild(document.createElement("span"));
  }

  if (editable) {
    const actions = document.createElement("div");
    actions.className = "wish-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-ghost btn-xs";
    editBtn.textContent = "Редактировать";
    editBtn.addEventListener("click", () => startEditWish(item));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-ghost-danger btn-xs";
    delBtn.textContent = "Удалить";
    delBtn.addEventListener("click", () => {
      openConfirmModal({
        title: "Удалить желание?",
        text: `Подарок «${item.title}» будет удалён из вашего вишлиста.`,
        confirmLabel: "Удалить",
        onConfirm: async () => {
          try {
            showLoading("Удаление...");
            await deleteWishItem(state.roomCode, getCurrentUid(), item.id);
            showToast("Желание удалено", "success");
          } catch (err) {
            showToast(friendlyErrorMessage(err), "error");
          } finally {
            hideLoading();
          }
        },
      });
    });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    footer.appendChild(actions);
  }

  card.appendChild(footer);
  return card;
}

function renderMyWishlist() {
  const container = el("my-wishlist-container");
  const count = state.myWishlist.length;
  el("my-wishlist-count").textContent = String(count);
  el("my-wishes-badge").textContent = String(count);

  container.innerHTML = "";
  if (count === 0) {
    container.innerHTML = `
      <div class="empty-inline">
        <div class="empty-emoji">📜</div>
        <div><strong>Ваш вишлист пока пуст</strong></div>
        <div class="tiny-note">Добавьте пару идей подарков со ссылками — вашему Тайному Санте будет намного проще!</div>
      </div>
    `;
    return;
  }

  state.myWishlist.forEach((item) => {
    container.appendChild(buildWishCard(item, { editable: true }));
  });
}

function startEditWish(item) {
  el("wish-edit-id").value = item.id;
  el("wish-title").value = item.title || "";
  el("wish-url").value = item.url || "";
  el("wish-price").value = item.price || "";
  el("wish-description").value = item.description || "";
  el("wish-form-title").textContent = "Редактировать желание";
  el("btn-save-wish").textContent = "💾 Сохранить изменения";
  el("btn-cancel-edit-wish").classList.remove("hidden");
  el("wish-title").focus();
}

function resetWishForm() {
  el("form-wish").reset();
  el("wish-edit-id").value = "";
  el("wish-form-title").textContent = "Добавить желание";
  el("btn-save-wish").textContent = "🎁 Добавить в вишлист";
  el("btn-cancel-edit-wish").classList.add("hidden");
}

function renderResultSection() {
  const room = state.roomData;
  const isDrawn = room?.status === "drawn";

  el("result-before-draw").classList.toggle("hidden", isDrawn);
  el("result-after-draw").classList.toggle("hidden", !isDrawn);

  if (!isDrawn) return;

  const recipientName = state.myAssignment?.recipientName || "Загрузка...";
  el("recipient-name").textContent = recipientName;
  el("recipient-avatar").textContent = getInitial(recipientName);
  el("recipient-wishlist-subtitle").textContent = state.myAssignment?.recipientName
    ? `Пожелания от участника: ${state.myAssignment.recipientName}`
    : "Пожелания от вашего подопечного";
}

function renderRecipientWishlist() {
  const container = el("recipient-wishlist-container");
  const count = state.recipientWishlist.length;
  el("recipient-wishes-count").textContent = String(count);

  container.innerHTML = "";
  if (count === 0) {
    container.innerHTML = `
      <div class="empty-inline">
        <div class="empty-emoji">🎁</div>
        <div><strong>Получатель пока не добавил желания</strong></div>
        <div class="tiny-note">Загляните сюда позже — список обновится автоматически, как только он что-нибудь добавит.</div>
      </div>
    `;
    return;
  }

  state.recipientWishlist.forEach((item) => {
    container.appendChild(buildWishCard(item, { editable: false }));
  });
}

/* =========================================================
   ПРЕДПРОСМОТР КОМНАТЫ ПРИ ПЕРЕХОДЕ ПО ССЫЛКЕ
   ========================================================= */

async function loadJoinPreview(roomCode) {
  const preview = el("join-room-preview");
  const code = normalizeRoomCode(roomCode);
  if (!code || !isFirebaseConfigured()) {
    preview.classList.add("hidden");
    return;
  }

  try {
    await ensureSignedIn();
    const room = await getRoom(code);
    if (!room) {
      preview.classList.add("hidden");
      return;
    }

    el("join-preview-name").textContent = room.name;
    const parts = [`Код: ${room.code}`];
    if (room.budget) parts.push(`Бюджет: ${room.budget}`);
    if (room.exchangeDate) parts.push(`Обмен: ${formatDateRu(room.exchangeDate)}`);
    if (room.status === "drawn") parts.push("Жеребьёвка уже проведена");
    el("join-preview-meta").textContent = parts.join(" • ");
    preview.classList.remove("hidden");
  } catch {
    preview.classList.add("hidden");
  }
}

/* =========================================================
   ОБРАБОТЧИКИ СОБЫТИЙ
   ========================================================= */

function bindEvents() {
  // Навигация
  el("nav-home-link").addEventListener("click", (e) => {
    e.preventDefault();
    if (state.roomCode) {
      leaveRoomView();
    } else {
      showView("home");
    }
  });

  el("btn-back-home").addEventListener("click", () => showView("home"));
  el("btn-leave-view").addEventListener("click", () => leaveRoomView());

  el("btn-open-create").addEventListener("click", () => showView("create"));
  el("btn-open-join").addEventListener("click", () => showView("join"));

  document.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => showView(btn.dataset.goto));
  });

  document.querySelectorAll("[data-switch-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.switchTab));
  });

  document.querySelectorAll(".room-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  el("btn-goto-result").addEventListener("click", () => switchTab("result"));

  // Копирование кода и ссылки
  el("btn-copy-code").addEventListener("click", () => {
    if (!state.roomCode) return;
    copyToClipboard(state.roomCode, `Код «${state.roomCode}» скопирован!`);
  });

  el("btn-copy-link").addEventListener("click", () => {
    if (!state.roomCode) return;
    const link = buildInviteLink(state.roomCode);
    copyToClipboard(link, "Ссылка-приглашение скопирована!");
  });

  // Автоформатирование кода комнаты при вводе
  el("join-room-code").addEventListener("input", (e) => {
    const cleaned = normalizeRoomCode(e.target.value);
    e.target.value = cleaned;
  });

  // Форма создания комнаты
  el("form-create-room").addEventListener("submit", async (e) => {
    e.preventDefault();
    const hostName = el("create-host-name").value;
    const roomName = el("create-room-name").value;
    const maxParticipants = el("create-max-participants").value;
    const budget = el("create-budget").value;
    const exchangeDate = el("create-exchange-date").value;

    try {
      showLoading("Создаём комнату...");
      const user = await ensureSignedIn();
      state.user = user;

      const roomCode = await createRoom({
        hostUid: user.uid,
        hostName,
        roomName,
        maxParticipants,
        budget,
        exchangeDate,
      });

      el("form-create-room").reset();
      showToast(`Комната создана! Код: ${roomCode}`, "success");
      enterRoom(roomCode);
    } catch (err) {
      showToast(friendlyErrorMessage(err), "error");
    } finally {
      hideLoading();
    }
  });

  // Форма присоединения к комнате
  el("form-join-room").addEventListener("submit", async (e) => {
    e.preventDefault();
    const roomCode = el("join-room-code").value;
    const userName = el("join-user-name").value;

    try {
      showLoading("Входим в комнату...");
      const user = await ensureSignedIn();
      state.user = user;

      const res = await joinRoom({
        roomCode,
        uid: user.uid,
        userName,
      });

      el("form-join-room").reset();
      el("join-room-preview").classList.add("hidden");

      if (res.alreadyMember) {
        showToast("С возвращением! Вы уже участвуете в этой комнате.", "info");
      } else {
        showToast("Вы успешно присоединились к комнате! Добавьте свой вишлист.", "success");
      }

      enterRoom(res.roomCode);
    } catch (err) {
      showToast(friendlyErrorMessage(err), "error");
    } finally {
      hideLoading();
    }
  });

  // Форма вишлиста
  el("form-wish").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.roomCode) return;

    const editId = el("wish-edit-id").value;
    const payload = {
      title: el("wish-title").value,
      url: el("wish-url").value,
      price: el("wish-price").value,
      description: el("wish-description").value,
    };

    try {
      showLoading(editId ? "Сохраняем изменения..." : "Добавляем желание...");
      const uid = getCurrentUid();

      if (editId) {
        await updateWishItem(state.roomCode, uid, editId, payload);
        showToast("Желание обновлено!", "success");
      } else {
        await addWishItem(state.roomCode, uid, payload);
        showToast("Подарок добавлен в вишлист!", "success");
      }
      resetWishForm();
    } catch (err) {
      showToast(friendlyErrorMessage(err), "error");
    } finally {
      hideLoading();
    }
  });

  el("btn-cancel-edit-wish").addEventListener("click", () => resetWishForm());

  // Запуск серверной жеребьёвки
  el("btn-run-draw").addEventListener("click", () => {
    if (!state.roomCode) return;
    openConfirmModal({
      title: "Запустить жеребьёвку?",
      text: "Сервер случайным образом распределит всех участников. После этого состав комнаты будет зафиксирован.",
      confirmLabel: "🎅 Запустить",
      onConfirm: async () => {
        try {
          showLoading("Проводим тайную жеребьёвку на сервере...");
          await triggerServerDraw(state.roomCode);
          showToast("Жеребьёвка завершена! Узнайте своего получателя.", "success", 5000);
          switchTab("result");
        } catch (err) {
          showToast(friendlyErrorMessage(err), "error", 6000);
        } finally {
          hideLoading();
        }
      },
    });
  });

  // Сброс жеребьёвки организатором
  el("btn-reset-draw").addEventListener("click", () => {
    if (!state.roomCode) return;
    openConfirmModal({
      title: "Сбросить жеребьёвку?",
      text: "Все текущие результаты будут удалены, и комната снова откроется для новых участников.",
      confirmLabel: "Сбросить",
      onConfirm: async () => {
        try {
          showLoading("Сбрасываем жеребьёвку...");
          await triggerResetDraw(state.roomCode);
          state.recipientWishlistOpen = false;
          el("recipient-wishlist-section").classList.add("hidden");
          showToast("Жеребьёвка сброшена. Можно добавить участников.", "info");
        } catch (err) {
          showToast(friendlyErrorMessage(err), "error");
        } finally {
          hideLoading();
        }
      },
    });
  });

  // Показать / скрыть вишлист получателя
  el("btn-toggle-recipient-wishlist").addEventListener("click", () => {
    state.recipientWishlistOpen = !state.recipientWishlistOpen;
    const section = el("recipient-wishlist-section");
    section.classList.toggle("hidden", !state.recipientWishlistOpen);
    el("btn-toggle-recipient-wishlist").textContent = state.recipientWishlistOpen
      ? "Скрыть вишлист"
      : "🎁 Посмотреть вишлист";

    if (state.recipientWishlistOpen) {
      section.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });

  // Модальное окно подтверждения
  el("btn-modal-cancel").addEventListener("click", () => closeConfirmModal());
  el("confirm-modal").addEventListener("click", (e) => {
    if (e.target === el("confirm-modal")) closeConfirmModal();
  });
  el("btn-modal-confirm").addEventListener("click", async () => {
    const action = state.confirmAction;
    closeConfirmModal();
    if (typeof action === "function") {
      await action();
    }
  });
}

/* =========================================================
   АНИМИРОВАННЫЙ ПАДАЮЩИЙ СНЕГ
   ========================================================= */

function initSnow() {
  const canvas = el("snow-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReduced) return;

  let width = 0;
  let height = 0;
  let flakes = [];

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = width;
    canvas.height = height;
    const count = Math.min(75, Math.max(28, Math.floor((width * height) / 22000)));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: Math.random() * 2.5 + 0.9,
      speedY: Math.random() * 0.75 + 0.35,
      speedX: Math.random() * 0.45 - 0.225,
      opacity: Math.random() * 0.48 + 0.18,
    }));
  }

  function tick() {
    ctx.clearRect(0, 0, width, height);
    for (const f of flakes) {
      f.y += f.speedY;
      f.x += f.speedX + Math.sin(f.y * 0.01) * 0.18;

      if (f.y > height + 6) {
        f.y = -6;
        f.x = Math.random() * width;
      }
      if (f.x > width + 6) f.x = -6;
      if (f.x < -6) f.x = width + 6;

      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 244, 220, ${f.opacity})`;
      ctx.fill();
    }
    requestAnimationFrame(tick);
  }

  resize();
  window.addEventListener("resize", resize, { passive: true });
  requestAnimationFrame(tick);
}

/* =========================================================
   ИНИЦИАЛИЗАЦИЯ ПРИЛОЖЕНИЯ
   ========================================================= */

async function initApp() {
  initSnow();
  bindEvents();

  if (!isFirebaseConfigured()) {
    el("config-warning").classList.remove("hidden");
  }

  // Проверяем параметр приглашения ?room=ABC123
  const params = new URLSearchParams(window.location.search);
  const urlRoom = normalizeRoomCode(params.get("room"));

  if (!isFirebaseConfigured()) {
    if (urlRoom) {
      el("join-room-code").value = urlRoom;
      showView("join");
    }
    return;
  }

  try {
    const existingUser = await waitForAuthState();
    state.user = existingUser;

    // Если открыта ссылка приглашения ?room=ABC123
    if (urlRoom) {
      if (existingUser) {
        showLoading("Проверяем комнату...");
        const member = await getParticipant(urlRoom, existingUser.uid);
        hideLoading();
        if (member) {
          enterRoom(urlRoom);
          return;
        }
      }

      el("join-room-code").value = urlRoom;
      showView("join");
      loadJoinPreview(urlRoom);
      return;
    }

    // Если ранее пользователь был в комнате и перезагрузил страницу
    const lastRoom = normalizeRoomCode(localStorage.getItem(LAST_ROOM_STORAGE_KEY));
    if (existingUser && lastRoom) {
      const member = await getParticipant(lastRoom, existingUser.uid);
      if (member) {
        enterRoom(lastRoom);
        return;
      }
      localStorage.removeItem(LAST_ROOM_STORAGE_KEY);
    }
  } catch (err) {
    hideLoading();
    console.error("Ошибка запуска:", err);
  }
}

initApp();
