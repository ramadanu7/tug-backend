const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

const uploadsDir = path.join(__dirname, 'uploads');
const dataDir = path.join(__dirname, 'data');
const contactsFile = path.join(dataDir, 'contacts.json');
const careersFile = path.join(dataDir, 'careers.json');
const publicDir = path.join(__dirname, 'public');

[uploadsDir, dataDir, publicDir].forEach((dir) => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
});

function ensureJsonFile(filePath) {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '[]', 'utf8');
  }
}

ensureJsonFile(contactsFile);
ensureJsonFile(careersFile);

function readJsonFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw || '[]');
  } catch (error) {
    console.error(`Error reading ${filePath}:`, error);
    return [];
  }
}

function writeJsonFile(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function safeCompare(a, b) {
  const valueA = Buffer.from(String(a || ''));
  const valueB = Buffer.from(String(b || ''));
  if (valueA.length !== valueB.length) return false;
  return crypto.timingSafeEqual(valueA, valueB);
}

function requireAdminAuth(req, res, next) {
  const expectedUser = process.env.ADMIN_USERNAME;
  const expectedPass = process.env.ADMIN_PASSWORD;
  const header = req.headers.authorization || '';

  if (!expectedUser || !expectedPass) {
    return res.status(500).json({
      success: false,
      message: 'Admin credentials are not configured.'
    });
  }

  if (!header.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Admin Dashboard"');
    return res.status(401).json({ success: false, message: 'Unauthorized.' });
  }

  const encoded = header.split(' ')[1] || '';
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  const parts = decoded.split(':');
  const username = parts.shift() || '';
  const password = parts.join(':');

  if (!safeCompare(username, expectedUser) || !safeCompare(password, expectedPass)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Admin Dashboard"');
    return res.status(401).json({ success: false, message: 'Unauthorized.' });
  }

  next();
}

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(uploadsDir));
app.use('/admin', requireAdminAuth, express.static(publicDir));

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadsDir);
  },
  filename: function (req, file, cb) {
    const safeName = file.originalname.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9.\-_]/g, '');
    cb(null, `${Date.now()}-${safeName}`);
  }
});

const fileFilter = (req, file, cb) => {
  const allowed = [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ];

  if (allowed.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only PDF, DOC, and DOCX files are allowed.'), false);
  }
};

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter
});

const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST,
  port: Number(process.env.EMAIL_PORT) || 465,
  secure: String(process.env.EMAIL_SECURE).toLowerCase() === 'true',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  }
});

app.get('/', (req, res) => {
  res.json({ success: true, message: 'TUG backend is running.' });
});

app.post('/api/contact', async (req, res) => {
  try {
    const { fullName, email, phone, subject, message } = req.body;

    if (!fullName || !email || !subject || !message) {
      return res.status(400).json({
        success: false,
        message: 'Please fill in all required contact fields.'
      });
    }

    const entry = {
      id: Date.now(),
      fullName,
      email,
      phone: phone || '',
      subject,
      message,
      createdAt: new Date().toISOString()
    };

    const contacts = readJsonFile(contactsFile);
    contacts.unshift(entry);
    writeJsonFile(contactsFile, contacts);

    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: process.env.RECEIVER_EMAIL,
      replyTo: email,
      subject: `New Contact Form Submission: ${subject}`,
      html: `
        <h2>New Contact Message</h2>
        <p><strong>Full Name:</strong> ${fullName}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Phone:</strong> ${phone || 'Not provided'}</p>
        <p><strong>Subject:</strong> ${subject}</p>
        <p><strong>Message:</strong></p>
        <p>${message}</p>
      `
    });

    return res.status(200).json({
      success: true,
      message: 'Contact message sent successfully.'
    });
  } catch (error) {
    console.error('Contact form error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to send contact message.'
    });
  }
});

app.post('/api/careers', (req, res, next) => {
  upload.single('cv')(req, res, function (err) {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          success: false,
          message: 'File is too large. Maximum size is 5MB.'
        });
      }

      return res.status(400).json({
        success: false,
        message: err.message || 'File upload failed.'
      });
    }

    next();
  });
}, async (req, res) => {
  try {
    const { fullName, email, phone, position, message } = req.body;

    if (!fullName || !email || !phone || !position) {
      return res.status(400).json({
        success: false,
        message: 'Please fill in all required career fields.'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload a CV or resume.'
      });
    }

    const entry = {
      id: Date.now(),
      fullName,
      email,
      phone,
      position,
      message: message || '',
      cvOriginalName: req.file.originalname,
      cvStoredName: req.file.filename,
      cvUrl: `/uploads/${req.file.filename}`,
      createdAt: new Date().toISOString()
    };

    const careers = readJsonFile(careersFile);
    careers.unshift(entry);
    writeJsonFile(careersFile, careers);

    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: process.env.RECEIVER_EMAIL,
      replyTo: email,
      subject: `New Career Application: ${position}`,
      html: `
        <h2>New Career Application</h2>
        <p><strong>Full Name:</strong> ${fullName}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Phone:</strong> ${phone}</p>
        <p><strong>Position:</strong> ${position}</p>
        <p><strong>Message:</strong></p>
        <p>${message || 'No message provided'}</p>
      `,
      attachments: [
        {
          filename: req.file.originalname,
          path: req.file.path
        }
      ]
    });

    return res.status(200).json({
      success: true,
      message: 'Career application submitted successfully.'
    });
  } catch (error) {
    console.error('Career form error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to submit career application.'
    });
  }
});

app.get('/api/admin/contacts', requireAdminAuth, (req, res) => {
  const contacts = readJsonFile(contactsFile);
  res.json({ success: true, data: contacts });
});

app.get('/api/admin/careers', requireAdminAuth, (req, res) => {
  const careers = readJsonFile(careersFile);
  res.json({ success: true, data: careers });
});

app.get('/api/admin/stats', requireAdminAuth, (req, res) => {
  const contacts = readJsonFile(contactsFile);
  const careers = readJsonFile(careersFile);

  res.json({
    success: true,
    data: {
      totalContacts: contacts.length,
      totalApplications: careers.length
    }
  });
});

app.use((err, req, res, next) => {
  console.error('Server error:', err);
  return res.status(500).json({
    success: false,
    message: err.message || 'Something went wrong on the server.'
  });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
