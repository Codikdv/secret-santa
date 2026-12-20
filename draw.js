/**
 * Модуль жеребьёвки (бесплатный тариф Firebase Spark, без Cloud Functions).
 *
 * Как это работает:
 * - Запустить или сбросить жеребьёвку может ТОЛЬКО организатор комнаты (проверяет firestore.rules).
 * - Случайное распределение без самоназначений выполняется при запуске и записывается
 *   в приватные документы rooms/{ROOM_CODE}/assignments/{GIVER_UID}.
 * - После записи каждый участник может прочитать ТОЛЬКО свой результат и вишлист
 *   своего получателя. Остальные участники чужие пары не видят.
 */

import {
  doc,
  collection,
  getDoc,
  getDocs,
  writeBatch,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db, auth, assertFirebaseReady } from "./firebase.js";
import { normalizeRoomCode } from "./rooms.js";

function randomInt(max) {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % max;
}

function cryptoShuffle(array) {
  const result = array.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

function generateDerangement(participants) {
  const n = participants.length;
  if (n < 3) {
    throw new Error("Для жеребьёвки нужно минимум 3 участника.");
  }

  for (let attempt = 0; attempt < 200; attempt++) {
    const receivers = cryptoShuffle(participants);
    let valid = true;
    for (let i = 0; i < n; i++) {
      if (receivers[i].uid === participants[i].uid) {
        valid = false;
        break;
      }
    }
    if (valid) {
      return participants.map((giver, idx) => ({
        giver,
        recipient: receivers[idx],
      }));
    }
  }

  const shuffled = cryptoShuffle(participants);
  return shuffled.map((giver, idx) => ({
    giver,
    recipient: shuffled[(idx + 1) % n],
  }));
}

/**
 * Запускает жеребьёвку (доступно только организатору на тарифе Spark).
 */
export async function triggerServerDraw(roomCode) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const callerUid = auth?.currentUser?.uid;
  if (!callerUid) throw new Error("Необходимо войти в систему.");

  const roomRef = doc(db, "rooms", code);
  const roomSnap = await getDoc(roomRef);
  if (!roomSnap.exists()) throw new Error("Комната не найдена.");

  const roomData = roomSnap.data();
  if (roomData.hostUid !== callerUid) {
    throw new Error("Только организатор может запустить жеребьёвку.");
  }
  if (roomData.status === "drawn") {
    throw new Error("Жеребьёвка уже проведена.");
  }

  const participantsSnap = await getDocs(collection(db, "rooms", code, "participants"));
  const participants = participantsSnap.docs.map((d) => ({
    uid: d.id,
    name: d.data().name || "Участник",
  }));

  if (participants.length < 3) {
    throw new Error("Для жеребьёвки необходимо минимум 3 участника.");
  }

  const pairs = generateDerangement(participants);
  const batch = writeBatch(db);

  for (const { giver, recipient } of pairs) {
    const assignmentRef = doc(db, "rooms", code, "assignments", giver.uid);
    batch.set(assignmentRef, {
      recipientUid: recipient.uid,
      recipientName: recipient.name,
      createdAt: serverTimestamp(),
    });
  }

  batch.update(roomRef, {
    status: "drawn",
    drawnAt: serverTimestamp(),
    participantCount: participants.length,
  });

  await batch.commit();
  return { ok: true, roomCode: code };
}

/**
 * Сбрасывает жеребьёвку (доступно только организатору).
 */
export async function triggerResetDraw(roomCode) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const callerUid = auth?.currentUser?.uid;
  if (!callerUid) throw new Error("Необходимо войти в систему.");

  const roomRef = doc(db, "rooms", code);
  const roomSnap = await getDoc(roomRef);
  if (!roomSnap.exists()) throw new Error("Комната не найдена.");

  if (roomSnap.data().hostUid !== callerUid) {
    throw new Error("Только организатор может сбросить жеребьёвку.");
  }

  // На тарифе Spark организатор не может делать list по assignments из-за приватности,
  // поэтому сначала читаем участников и удаляем их документы assignments по известным UID.
  const participantsSnap = await getDocs(collection(db, "rooms", code, "participants"));
  const batch = writeBatch(db);

  participantsSnap.docs.forEach((pDoc) => {
    batch.delete(doc(db, "rooms", code, "assignments", pDoc.id));
  });

  batch.update(roomRef, {
    status: "waiting",
    drawnAt: null,
  });

  await batch.commit();
  return { ok: true, roomCode: code };
}

/**
 * Подписка на личный результат жеребьёвки текущего пользователя.
 */
export function subscribeMyAssignment(roomCode, uid, onData, onError) {
  assertFirebaseReady();
  const code = normalizeRoomCode(roomCode);
  const assignmentRef = doc(db, "rooms", code, "assignments", uid);

  return onSnapshot(
    assignmentRef,
    (snap) => {
      onData(snap.exists() ? snap.data() : null);
    },
    (error) => {
      console.error("Ошибка загрузки результата жеребьёвки:", error);
      if (onError) onError(error);
    }
  );
}
