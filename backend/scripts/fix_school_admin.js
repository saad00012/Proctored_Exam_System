const { admin, db } = require('../src/firebase');

async function fixSchoolAdmin() {
  const authUser = await admin.auth().getUserByEmail('school@dnyanshree.edu.in');
  console.log(`Setting superadmin role in Firestore for ${authUser.email} (UID: ${authUser.uid})...`);
  
  await db.collection('users').doc(authUser.uid).set({
    uid: authUser.uid,
    email: authUser.email,
    name: 'School',
    role: 'superadmin',
    department: 'Administration',
    departments: [
      'Administration',
      'AI & DS Engineering',
      'Civil Engineering',
      'Civil & Environmental Engineering',
      'Computer Science & Engineering',
      'Electrical Engineering',
      'Electrical & Computer Engineering',
      'Electronics & Telecommunication Engineering',
      'Mechanical Engineering',
      'Mechanical & Mechatronics Engineering',
      'Applied Science & Engineering'
    ],
    semester: 'N/A',
    prnNumber: 'N/A',
    updatedAt: new Date().toISOString()
  }, { merge: true });

  console.log('✓ Successfully set school@dnyanshree.edu.in as superadmin in Firestore!');
}

fixSchoolAdmin().catch(console.error);
