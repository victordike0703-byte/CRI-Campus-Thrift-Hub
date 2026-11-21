#!/usr/bin/env node
/* Seeds demo listings so the market looks alive on first visit.
   Run: node seed-items.js   (safe to run more than once) */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DB_PATH = path.join(ROOT, 'data', 'db.json');
const SEED_DIR = path.join(ROOT, 'uploads', 'seed');

const demo = [
  {
    email: 'ada@cri.ng',
    title: 'Higher Engineering Mathematics (7th ed.) — B.S. Grewal',
    category: 'Textbooks & Notes',
    condition: 'Like new',
    description: 'Clean copy, no torn pages, only light pencil notes in the first two chapters. Everything an engineering student needs for MTH 201–301. Selling because I\'ve graduated.',
    price: 6500,
    photo: 'textbook.jpg'
  },
  {
    email: 'ada@cri.ng',
    title: 'HP 15 Laptop — Core i5, 8GB RAM, 256GB SSD',
    category: 'Electronics & Gadgets',
    condition: 'Fairly used',
    description: 'Two years of faithful service. Battery still holds 3+ hours. Fresh Windows install, no faults. Comes with the original charger and a padded sleeve. Perfect for projects and online classes.',
    price: 95000,
    photo: 'laptop.jpg'
  },
  {
    email: 'tunde@cri.ng',
    title: 'Wireless Headphones — deep bass, 20h battery',
    category: 'Electronics & Gadgets',
    condition: 'Like new',
    description: 'Bought last semester, barely used them (I prefer earbuds). Noise isolation is great for the library. Box, cable and pouch included.',
    price: 9000,
    photo: 'headphones.jpg'
  },
  {
    email: 'tunde@cri.ng',
    title: 'Nike Sneakers — UK 42, barely worn',
    category: 'Fashion & Shoes',
    condition: 'Fairly used',
    description: 'Worn about five times, always kept in the box. Selling because they\'re half a size small for me. Soles and stitching are perfect.',
    price: 14000,
    photo: 'sneakers.jpg'
  },
  {
    email: 'ada@cri.ng',
    title: 'Study Desk Lamp — 3 brightness levels',
    category: 'Furniture & Home',
    condition: 'Fairly used',
    description: 'Great for night reading in the hostel. Adjustable arm, warm/white light modes. Small scratch on the base (see photo) otherwise works perfectly.',
    price: 3500,
    photo: 'lamp.jpg'
  },
  {
    email: 'tunde@cri.ng',
    title: 'Binatone Blender — 1.5L jug, smooth crunch',
    category: 'Kitchen & Appliances',
    condition: 'Heavily used',
    description: 'Three years of smoothies and pepper grinding! Motor is strong, the jug has a small chip at the top (doesn\'t affect use). Ideal for hostel cooking on a budget.',
    price: 5500,
    photo: 'blender.jpg'
  }
];

const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
if (db.items.some(i => i.title && i.title.includes('Seed marker'))) {
  console.log('Demo items already seeded — skipping.');
  process.exit(0);
}

let added = 0;
for (const d of demo) {
  const seller = db.users.find(u => u.email === d.email);
  const photoPath = path.join(SEED_DIR, d.photo);
  if (!seller || !fs.existsSync(photoPath)) { console.log('skip (no seller/photo):', d.title); continue; }
  db.items.push({
    id: 'it_seed_' + d.photo.replace(/\W+/g, ''),
    sellerId: seller.id,
    title: d.title,
    description: d.description,
    category: d.category,
    condition: d.condition,
    price: d.price,
    commissionRate: db.settings.commissionRate,
    photos: ['/uploads/seed/' + d.photo],
    status: 'available',
    createdAt: Date.now() - (added + 1) * 3600e3 * 5,
    updatedAt: Date.now()
  });
  added++;
}
fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 1));
console.log(`Seeded ${added} demo items.`);
