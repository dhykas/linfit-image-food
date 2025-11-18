const express = require('express');
const multer = require('multer');
const puppeteer = require('puppeteer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
const port = 3000;

// Enable CORS
// app.use(cors());
app.use(cors({
  origin: 'http://localhost:3000',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// Ensure uploads directory exists
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
  console.log(`Created uploads directory at: ${uploadDir}`);
}

// Multer config: use memory storage
const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed!'), false);
  },
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

// Middleware
app.use(express.json());
app.use(express.static('public'));

// --------------------- NUTRITION ANALYSIS ---------------------
async function analyzeNutrition(imagePath) {
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();
    await page.goto('https://www.foodcaloriesnap.com', { waitUntil: 'networkidle2' });

    // Upload image
    const fileInput = await page.$('input[type="file"]');
    await fileInput.uploadFile(imagePath);

    // Click "Analyze Calories"
    const buttons = await page.$$('button');
    for (const button of buttons) {
      const text = await page.evaluate(el => el.innerText, button);
      if (text.includes('Analyze Calories')) {
        await button.click();
        break;
      }
    }

    // Wait for analysis result
    await page.waitForSelector('.text-4xl.font-bold.text-orange-600', { timeout: 45000 });

    // Extract all detected food items
    const items = await page.evaluate(() => {
      const itemBlocks = Array.from(document.querySelectorAll('.bg-gray-50.rounded-lg.p-4.border.border-gray-200'));
      return itemBlocks.map(block => {
        const name = block.querySelector('h5')?.innerText?.trim() || 'Unknown';
        const caloriesText = block.querySelector('.text-orange-600')?.innerText?.replace(/[^0-9.]/g, '') || '0';
        const calories = parseFloat(caloriesText);

        const nutrition = {};
        const labels = block.querySelectorAll('.text-gray-500');
        labels.forEach(label => {
          const key = label.innerText.trim().toLowerCase();
          const valEl = label.parentElement.querySelector('.font-medium');
          const valText = valEl?.innerText?.replace(/[^0-9.]/g, '') || '0';
          nutrition[key] = parseFloat(valText);
        });

        return { name, calories, ...nutrition };
      });
    });

    // Compute total calories and totals for macros
    const total = items.reduce(
      (acc, item) => {
        acc.calories += item.calories;
        acc.protein += item.protein || 0;
        acc.carbs += item.carbs || 0;
        acc.fat += item.fat || 0;
        acc.fiber += item.fiber || 0;
        acc.sugar += item.sugar || 0;
        return acc;
      },
      { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sugar: 0 }
    );

    return { items, total };
  } catch (error) {
    throw new Error(`Analysis failed: ${error.message}`);
  } finally {
    if (browser) await browser.close();
  }
}

// --------------------- ROUTES ---------------------
app.get('/health', (req, res) => {
  res.json({ status: 'OK', message: 'Nutrition API is running' });
});

app.post('/analyze-nutrition', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        error: 'No image file provided',
        message: 'Please upload an image file'
      });
    }

    // Save image to /uploads
    const filePath = path.join(uploadDir, `${Date.now()}-${req.file.originalname}`);
    fs.writeFileSync(filePath, req.file.buffer);
    console.log(`Saved uploaded image: ${filePath}`);

    // Analyze
    const nutritionData = await analyzeNutrition(filePath);

    // Remove file after processing
    fs.unlinkSync(filePath);
    console.log({
      success: true,
      filename: req.file.originalname,
      ...nutritionData,
      timestamp: new Date().toISOString()
    })
    res.json({
      success: true,
      filename: req.file.originalname,
      ...nutritionData,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Error analyzing nutrition:', error);
    res.status(500).json({
      success: false,
      error: error.message,
      message: 'Failed to analyze nutrition information'
    });
  }
});

// --------------------- ERROR HANDLER ---------------------
app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      error: 'File too large',
      message: 'Please upload an image smaller than 10MB'
    });
  }
  res.status(500).json({ error: 'Internal server error', message: error.message });
});

// --------------------- START SERVER ---------------------
if (require.main === module) {
  app.listen(port, () => {
    console.log(`\n✅ Nutrition Analysis API running at http://localhost:${port}`);
    console.log('Endpoints:');
    console.log('  GET  /health');
    console.log('  POST /analyze-nutrition');
  });
}

module.exports = app;
