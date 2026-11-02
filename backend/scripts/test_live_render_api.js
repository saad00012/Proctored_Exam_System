const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { admin } = require('../src/firebase');

async function testRenderArchiveApi() {
  console.log("1. Creating custom token for admin...");
  // Find school or admin user UID
  const user = await admin.auth().getUserByEmail('school@dnyanshree.edu.in').catch(async () => {
    return await admin.auth().getUserByEmail('admin@dnyanshree.edu.in');
  });

  console.log(`   Found user: ${user.email} (UID: ${user.uid})`);
  const customToken = await admin.auth().createCustomToken(user.uid);

  console.log("2. Exchanging custom token for ID token via Google Identity Toolkit...");
  const apiKey = 'AIzaSyAwQ5Xdp0LkOOLopbhy7weM5XZR6xW9H8E';
  const tokenRes = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: customToken, returnSecureToken: true })
  });

  const tokenData = await tokenRes.json();
  if (!tokenData.idToken) {
    console.error("Failed to get ID token:", tokenData);
    return;
  }
  const idToken = tokenData.idToken;
  console.log("   ✓ Successfully obtained Firebase ID token!");

  console.log("3. Calling Render API: /admin/archive/stats ...");
  const statsRes = await fetch('https://proctored-exam-system-3z35.onrender.com/admin/archive/stats', {
    headers: { 'Authorization': `Bearer ${idToken}` }
  });
  console.log(`   Status: ${statsRes.status} ${statsRes.statusText}`);
  const statsBody = await statsRes.text();
  console.log("   Body:", statsBody);

  console.log("\n4. Calling Render API: /admin/archive/attempts?search=24067971242515 ...");
  const attRes = await fetch('https://proctored-exam-system-3z35.onrender.com/admin/archive/attempts?search=24067971242515', {
    headers: { 'Authorization': `Bearer ${idToken}` }
  });
  console.log(`   Status: ${attRes.status} ${attRes.statusText}`);
  const attBody = await attRes.text();
  console.log("   Body:", attBody);
}

testRenderArchiveApi().catch(console.error);
