const fs = require('fs');
const path = require('path');

const backupDir = 'C:\\Users\\Admin\\Desktop\\Major Projects\\Proctored Exam app\\backups\\backup_2026-10-29T05-07-34';
const users = JSON.parse(fs.readFileSync(path.join(backupDir, 'users.json'), 'utf8'));

const target = users.filter(u => 
  (u.email && u.email.toLowerCase().includes('huddedar')) ||
  (u.name && u.name.toLowerCase().includes('huddedar')) ||
  (u.email && u.email.toLowerCase().includes('sandeep'))
);

fs.writeFileSync('C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/huddedar_user_check.json', JSON.stringify(target, null, 2));
