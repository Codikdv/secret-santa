/**
 * Модуль управления комнатами и участниками (Firestore).
 * Каждая комната хранится по адресу rooms/{ROOM_CODE}.
 * Участники хранятся в подколлекции rooms/{ROOM_CODE}/participants/{UID}.
 */

import {
  doc,
  getDoc,
  setDoc,
  collection,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  query,
  orderBy,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db, assertFirebaseReady } from "./firebase.js";

// Алфавит без похожих символов (0/O, 1/I/L)
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Нормализует код комнаты (верхний регистр, без пробелов).
 */
export function normalizeRoomCode(rawCode) {
  return String(rawCode || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 10);
}

/**
 * Генерирует криптостойкий код комнаты длиной 6 символов.
 */
function generateRoomCode(length = 6) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return result;
}

/**
 * Строит ссылку-приглашение для GitHub Pages / Firebase Hosting.
 */
export function buildInviteLink(roomCode) {
  const url = new URL(window.location.href);
  url.hash = "";
  url.search = "";
  url.searchParams.set("room", normalizeRoomCode(roomCode));
  return url.toString();
}

/**
 * Получает документ комнаты по коду (без создания).
 */
export async function getRoom(roomCode) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  if (!code) return null;

  const snap = await getDoc(doc(db, "rooms", code));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

/**
 * Проверяет, состоит ли пользователь уже в комнате.
 */
export async function getParticipant(roomCode, uid) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  if (!code || !uid) return null;

  const snap = await getDoc(doc(db, "rooms", code, "participants", uid));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

/**
 * Создаёт новую независимую комнату и добавляет организатора первым участником.
 */
export async function createRoom({
  hostUid,
  hostName,
  roomName,
  maxParticipants,
  budget,
  exchangeDate,
}) {
  assertFirebaseReady();

  const cleanHostName = hostName.trim();
  const cleanRoomName = roomName.trim();
  const parsedMax =
    maxParticipants !== "" && maxParticipants !== null && maxParticipants !== undefined
      ? Number(maxParticipants)
      : null;

  if (!cleanHostName || cleanHostName.length < 1) {
    throw new Error("Пожалуйста, укажите ваше имя.");
  }
  if (!cleanRoomName || cleanRoomName.length < 2) {
    throw new Error("Пожалуйста, укажите название комнаты (минимум 2 символа).");
  }
  if (parsedMax !== null && (Number.isNaN(parsedMax) || parsedMax < 3 || parsedMax > 200)) {
    throw new Error("Максимальное количество участников должно быть от 3 до 200.");
  }

  // Генерируем уникальный код (до 5 попыток на случай коллизии)
  let roomCode = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateRoomCode(6);
    const existing = await getDoc(doc(db, "rooms", candidate));
    if (!existing.exists()) {
      roomCode = candidate;
      break;
    }
  }

  if (!roomCode) {
    throw new Error("Не удалось сгенерировать уникальный код комнаты. Попробуйте ещё раз.");
  }

  const roomRef = doc(db, "rooms", roomCode);
  const participantRef = doc(db, "rooms", roomCode, "participants", hostUid);

  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (roomSnap.exists()) {
      throw new Error("Код комнаты уже занят. Попробуйте ещё раз.");
    }

    tx.set(roomRef, {
      code: roomCode,
      name: cleanRoomName,
      hostUid,
      status: "waiting", // 'waiting' | 'drawn'
      maxParticipants: parsedMax,
      budget: budget ? String(budget).trim() : "",
      exchangeDate: exchangeDate ? String(exchangeDate).trim() : "",
      participantCount: 1,
      createdAt: serverTimestamp(),
      drawnAt: null,
    });

    tx.set(participantRef, {
      uid: hostUid,
      name: cleanHostName,
      isHost: true,
      joinedAt: serverTimestamp(),
      hasWishlist: false,
      wishlistCount: 0,
    });
  });

  return roomCode;
}

/**
 * Присоединяет пользователя к комнате.
 * Запрещает повторное добавление того же UID, вход после жеребьёвки
 * и превышение maxParticipants.
 */
export async function joinRoom({ roomCode, uid, userName }) {
  assertFirebaseReady();

  const code = normalizeRoomCode(roomCode);
  const cleanName = userName.trim();

  if (!code || code.length < 4) {
    throw new Error("Введите корректный код комнаты.");
  }
  if (!cleanName) {
    throw new Error("Пожалуйста, укажите ваше имя.");
  }

  const roomRef = doc(db, "rooms", code);
  const participantRef = doc(db, "rooms", code, "participants", uid);

  const result = await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) {
      throw new Error(`Комната с кодом «${code}» не найдена.`);
    }

    const roomData = roomSnap.data();
    const participantSnap = await tx.get(participantRef);

    // Если пользователь уже в комнате — не добавляем повторно, просто возвращаем вход
    if (participantSnap.exists()) {
      return { alreadyMember: true, roomCode: code };
    }

    if (roomData.status === "drawn") {
      throw new Error(
        "Жеребьёвка в этой комнате уже проведена. Присоединиться к ней сейчас нельзя."
      );
    }

    const currentCount = Number(roomData.participantCount || 0);
    if (
      roomData.maxParticipants &&
      currentCount >= Number(roomData.maxParticipants)
    ) {
      throw new Error("В этой комнате уже достигнуто максимальное количество участников.");
    }

    tx.set(participantRef, {
      uid,
      name: cleanName,
      isHost: roomData.hostUid === uid,
      joinedAt: serverTimestamp(),
      hasWishlist: false,
      wishlistCount: 0,
    });

    tx.update(roomRef, {
      participantCount: currentCount + 1,
    });

    return { alreadyMember: false, roomCode: code };
  });

  return result;
}

/**
 * Подписка на обновления документа комнаты в реальном времени.
 */
export function subscribeRoom(roomCode, onData, onError) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const roomRef = doc(db, "rooms", code);

  return onSnapshot(
    roomRef,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData({ id: snap.id, ...snap.data() });
    },
    (error) => {
      console.error("Ошибка подписки на комнату:", error);
      if (onError) onError(error);
    }
  );
}

/**
 * Подписка на список участников комнаты в реальном времени.
 */
export function subscribeParticipants(roomCode, onData, onError) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const q = query(
    collection(db, "rooms", code, "participants"),
    orderBy("joinedAt", "asc")
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));
      onData(list);
    },
    (error) => {
      console.error("Ошибка подписки на участников:", error);
      if (onError) onError(error);
    }
  );
}
