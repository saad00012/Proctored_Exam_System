const fs = require('fs');
const path = require('path');
require('dotenv').config();

let admin = null;
let db = null;

try {
  admin = require('firebase-admin');
  if (admin.apps && admin.apps.length > 0) {
    db = admin.firestore();
  }
} catch (_) {}

const serviceAccountPath = path.resolve(__dirname, '..', process.env.FIREBASE_SERVICE_ACCOUNT_PATH || 'service-account.json');

if (!db && process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    db = admin.firestore();
    console.log('✅ Firebase Admin SDK initialized successfully via JSON environment variable.');
  } catch (error) {
    if (admin.apps && admin.apps.length > 0) {
      db = admin.firestore();
    } else {
      console.error('❌ Failed to initialize Firebase Admin SDK from env var:', error.message);
    }
  }
} else if (!db && fs.existsSync(serviceAccountPath)) {
  try {
    const serviceAccount = require(serviceAccountPath);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    db = admin.firestore();
    console.log('✅ Firebase Admin SDK initialized successfully with service account JSON.');
  } catch (error) {
    if (admin.apps && admin.apps.length > 0) {
      db = admin.firestore();
    } else {
      console.error('❌ Failed to initialize Firebase Admin SDK:', error.message);
    }
  }
} else if (!db && process.env.NODE_ENV === 'production') {
  try {
    admin.initializeApp({
      credential: admin.credential.applicationDefault()
    });
    db = admin.firestore();
    console.log('✅ Firebase Admin SDK initialized using Google Cloud Application Default Credentials.');
  } catch (error) {
    if (admin.apps && admin.apps.length > 0) {
      db = admin.firestore();
    } else {
      console.error('❌ Failed to initialize Firebase Admin SDK with Application Default Credentials:', error.message);
    }
  }
} else if (!db) {
  console.warn(`⚠️ Warning: Service account file not found at ${serviceAccountPath}. Running in Mock mode.`);
}

module.exports = {
  admin,
  db
};
