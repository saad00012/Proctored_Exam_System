import API_BASE_URL from '../config';
import { auth } from '../firebase';

const listeners = new Map(); // col -> Set<() => void>

async function getToken() {
  try {
    if (auth && auth.currentUser) {
      return await auth.currentUser.getIdToken();
    }
  } catch (_) {}
  return '';
}

function notifyListeners(col) {
  const set = listeners.get(col);
  if (set) {
    set.forEach(fn => {
      try { fn(); } catch (_) {}
    });
  }
}

export function collection(_db, colName) {
  return { _type: 'collection', col: colName };
}

export function doc(_db, colName, id) {
  return { _type: 'doc', col: colName, id };
}

export function where(field, op, val) {
  return { field, op, val };
}

export function query(colRef, ...constraints) {
  return { _type: 'query', col: colRef.col, constraints };
}

function applyConstraints(items, constraints = []) {
  return items.filter(item =>
    constraints.every(c => {
      if (c.op === '==') return item[c.field] === c.val;
      if (c.op === 'in' && Array.isArray(c.val)) return c.val.includes(item[c.field]);
      return true;
    })
  );
}

function makeSnapshot(col, items) {
  const docs = items.map(item => ({
    id: item.id,
    exists: () => true,
    data: () => item,
    ref: doc(null, col, item.id)
  }));
  return {
    docs,
    size: docs.length,
    empty: docs.length === 0,
    forEach: (cb) => docs.forEach(cb)
  };
}

export async function getDocs(qOrCol) {
  const col = qOrCol.col;
  const constraints = qOrCol.constraints || [];
  const token = await getToken();
  const headers = token ? { Authorization: `Bearer ${token}` } : {};

  let items = [];
  if (col === 'questions') {
    const paperConstraint = constraints.find(c => c.field === 'paperId' && c.op === '==');
    const url = paperConstraint
      ? `${API_BASE_URL}/api/questions?paperId=${encodeURIComponent(paperConstraint.val)}`
      : `${API_BASE_URL}/api/questions`;
    const res = await fetch(url, { headers });
    const data = await res.json();
    items = data.questions || [];
  } else if (col === 'exams' || col === 'papers') {
    const res = await fetch(`${API_BASE_URL}/api/bootstrap`, { headers });
    const data = await res.json();
    items = col === 'exams' ? (data.exams || []) : (data.papers || []);
  } else if (col === 'question_bank') {
    const res = await fetch(`${API_BASE_URL}/api/question-bank`, { headers });
    const data = await res.json();
    items = data.items || [];
  }

  return makeSnapshot(col, applyConstraints(items, constraints));
}

function colToEndpoint(col) {
  if (col === 'question_bank') return 'question-bank';
  return col;
}

export async function addDoc(colRef, payload) {
  const col = colRef.col;
  const token = await getToken();
  const res = await fetch(`${API_BASE_URL}/api/${colToEndpoint(col)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to create ${col}`);
  }
  const data = await res.json();
  const created = data.exam || data.paper || data.question || data.item || {};
  notifyListeners(col);
  return { id: created.id || payload.id };
}

export async function setDoc(docRef, payload) {
  const col = docRef.col;
  const token = await getToken();
  const res = await fetch(`${API_BASE_URL}/api/${colToEndpoint(col)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ ...payload, id: docRef.id })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to save ${col}`);
  }
  notifyListeners(col);
}

export async function updateDoc(docRef, patch) {
  const col = docRef.col;
  const token = await getToken();
  const res = await fetch(`${API_BASE_URL}/api/${colToEndpoint(col)}/${docRef.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(patch)
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to update ${col}`);
  }
  notifyListeners(col);
}

export async function deleteDoc(docRef) {
  const col = docRef.col;
  const token = await getToken();
  const res = await fetch(`${API_BASE_URL}/api/${colToEndpoint(col)}/${docRef.id}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`
    }
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to delete ${col}`);
  }
  notifyListeners(col);
}

export function onSnapshot(qOrCol, callback) {
  const col = qOrCol.col;
  let active = true;

  const refresh = async () => {
    if (!active) return;
    try {
      const snap = await getDocs(qOrCol);
      if (active) callback(snap);
    } catch (err) {
      console.warn(`onSnapshot shim refresh warning (${col}):`, err.message);
    }
  };

  if (!listeners.has(col)) listeners.set(col, new Set());
  listeners.get(col).add(refresh);

  refresh();

  return () => {
    active = false;
    listeners.get(col)?.delete(refresh);
  };
}
