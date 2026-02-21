const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const TelegramBot = require('node-telegram-bot-api');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());

// MongoDB ulanish
mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/ekoxcoin')
  .then(() => console.log('MongoDB ulandi ✅'))
  .catch(err => console.log('MongoDB xato:', err));

// User modeli
const userSchema = new mongoose.Schema({
  telegramId: { type: String, unique: true, required: true },
  username: String,
  firstName: String,
  coins: { type: Number, default: 0 },
  energy: { type: Number, default: 1000 },
  maxEnergy: { type: Number, default: 1000 },
  tapPower: { type: Number, default: 1 },
  lastEnergyUpdate: { type: Date, default: Date.now },
  referredBy: String,
  referrals: [String],
  createdAt: { type: Date, default: Date.now }
});

const User = mongoose.model('User', userSchema);

// Energiyani qayta tiklash funksiyasi (sekundiga 1 energia)
function recoverEnergy(user) {
  const now = Date.now();
  const lastUpdate = new Date(user.lastEnergyUpdate).getTime();
  const secondsPassed = Math.floor((now - lastUpdate) / 1000);
  const recovered = Math.min(secondsPassed * 1, user.maxEnergy - user.energy);
  user.energy = Math.min(user.energy + recovered, user.maxEnergy);
  user.lastEnergyUpdate = now;
  return user;
}

// === API Routes ===

// Foydalanuvchini olish yoki yaratish
app.post('/api/user', async (req, res) => {
  try {
    const { telegramId, username, firstName, referredBy } = req.body;
    
    let user = await User.findOne({ telegramId });
    
    if (!user) {
      user = new User({ telegramId, username, firstName });
      
      // Referal tizimi
      if (referredBy && referredBy !== telegramId) {
        user.referredBy = referredBy;
        const referrer = await User.findOne({ telegramId: referredBy });
        if (referrer) {
          referrer.referrals.push(telegramId);
          referrer.coins += 5000; // Referal uchun bonus
          await referrer.save();
        }
      }
      await user.save();
    }
    
    // Energiyani tiklash
    user = recoverEnergy(user);
    await user.save();
    
    res.json({ success: true, user });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Tap qilish
app.post('/api/tap', async (req, res) => {
  try {
    const { telegramId, taps } = req.body;
    
    let user = await User.findOne({ telegramId });
    if (!user) return res.status(404).json({ error: 'Foydalanuvchi topilmadi' });
    
    // Energiyani tiklash
    user = recoverEnergy(user);
    
    const actualTaps = Math.min(taps, user.energy);
    if (actualTaps <= 0) {
      return res.json({ success: false, message: 'Energia yetarli emas!', user });
    }
    
    user.energy -= actualTaps;
    user.coins += actualTaps * user.tapPower;
    
    await user.save();
    res.json({ success: true, user, earnedCoins: actualTaps * user.tapPower });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Leaderboard
app.get('/api/leaderboard', async (req, res) => {
  try {
    const users = await User.find()
      .sort({ coins: -1 })
      .limit(50)
      .select('username firstName coins telegramId');
    res.json({ success: true, users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Referallar
app.get('/api/referrals/:telegramId', async (req, res) => {
  try {
    const user = await User.findOne({ telegramId: req.params.telegramId });
    if (!user) return res.status(404).json({ error: 'Topilmadi' });
    
    const referrals = await User.find({ telegramId: { $in: user.referrals } })
      .select('username firstName coins');
    
    res.json({ success: true, referrals, count: referrals.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// === Telegram Bot ===
const BOT_TOKEN = process.env.BOT_TOKEN;
const MINI_APP_URL = process.env.MINI_APP_URL || 'https://your-app.com';

if (BOT_TOKEN) {
  const bot = new TelegramBot(BOT_TOKEN, { polling: true });

  bot.onText(/\/start(.*)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const telegramId = msg.from.id.toString();
    const referredBy = match[1].trim() || null;

    // Foydalanuvchini yaratish
    try {
      let user = await User.findOne({ telegramId });
      if (!user) {
        user = new User({
          telegramId,
          username: msg.from.username,
          firstName: msg.from.first_name,
          referredBy: referredBy || undefined
        });
        if (referredBy && referredBy !== telegramId) {
          const referrer = await User.findOne({ telegramId: referredBy });
          if (referrer) {
            referrer.referrals.push(telegramId);
            referrer.coins += 5000;
            await referrer.save();
          }
        }
        await user.save();
      }
    } catch (e) {}

    const keyboard = {
      inline_keyboard: [[
        {
          text: '🚀 EkoxCoin O\'ynash',
          web_app: { url: `${MINI_APP_URL}?userId=${telegramId}` }
        }
      ], [
        {
          text: '👥 Do\'stlarni taklif qilish',
          callback_data: 'referral'
        }
      ]]
    };

    bot.sendMessage(chatId, 
      `🪙 *EkoxCoin*'ga xush kelibsiz!\n\n` +
      `👆 Tap qiling, coin yig'ing!\n` +
      `👥 Do'stlarni taklif qilib bonus oling!\n\n` +
      `Boshlash uchun tugmani bosing 👇`,
      { parse_mode: 'Markdown', reply_markup: keyboard }
    );
  });

  bot.on('callback_query', async (query) => {
    const telegramId = query.from.id.toString();
    if (query.data === 'referral') {
      const link = `https://t.me/${(await bot.getMe()).username}?start=${telegramId}`;
      bot.sendMessage(query.message.chat.id,
        `🔗 Sizning referal havolangiz:\n\`${link}\`\n\n` +
        `Har bir do'st uchun *5,000 coin* olasiz! 🎁`,
        { parse_mode: 'Markdown' }
      );
    }
    bot.answerCallbackQuery(query.id);
  });

  console.log('Telegram bot ishga tushdi ✅');
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server ${PORT}-portda ishlayapti ✅`));
