// server.js – ПОЛНЫЙ ФАЙЛ с COMBO способностями (Universal = джокер) и ВСЕМИ логами
require('dotenv').config();
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const cors = require('cors');
const jwt = require('jsonwebtoken');

const app = express();
const port = process.env.PORT || 3001;

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);
const JWT_SECRET = process.env.JWT_SECRET || 'your_secret_key';

app.use(cors({
  origin: ['https://apf-app.vercel.app', 'http://localhost:5173'],
  credentials: true
}));
app.use(express.json());

// Middleware
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid token' });
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

const safeNumber = (val) => {
  if (val === null || val === undefined || val === '') return 0;
  const num = Number(val);
  return isNaN(num) ? 0 : num;
};

// Глобальный кэш коэффициентов
let COEFFICIENTS = {};

async function loadCoefficients() {
  try {
    const { data, error } = await supabase
      .from('base_coefficients')
      .select('coef_key, coef_value');
    
    if (error) {
      console.error('❌ Failed to load coefficients:', error);
      return;
    }
    
    COEFFICIENTS = {};
    
    data.forEach(row => {
      COEFFICIENTS[row.coef_key] = parseFloat(row.coef_value);
    });
    
    console.log(`✅ Loaded ${Object.keys(COEFFICIENTS).length} coefficients from DB`);
  } catch (err) {
    console.error('❌ Error loading coefficients:', err);
  }
}

// Загружаем коэффициенты при старте
loadCoefficients();

// Периодически обновляем кэш (каждые 5 минут)
setInterval(loadCoefficients, 5 * 60 * 1000);

// API для получения коэффициентов
app.get('/api/coefficients', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('base_coefficients')
      .select('*')
      .order('coef_key');
    
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Вспомогательные функции для получения коэффициентов
function getCoef(key) {
  return COEFFICIENTS[key] !== undefined ? COEFFICIENTS[key] : 0;
}

function getWeightCoefficient(weightClass) {
  if (!weightClass) return 1.0;
  const key = `weight_${weightClass}`;
  return getCoef(key) || 1.0;
}

// ========== FIGHT PASS - ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ==========

async function getUserExpMultiplier(userId) {
  try {
    const { data: activePass, error } = await supabase
      .from('user_fight_pass')
      .select('payments_fight_pass!inner (exp_multiplier)')
      .eq('user_id', userId)
      .eq('is_active', true)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    
    if (error) throw error;
    
    if (activePass) {
      const multiplier = activePass.payments_fight_pass.exp_multiplier || 1.0;
      console.log(`✅ User ${userId} has Fight Pass, EXP multiplier: ${multiplier}x`);
      return multiplier;
    }
    
    return 1.0;
  } catch (err) {
    console.error('❌ Error getting user exp multiplier:', err);
    return 1.0;
  }
}

const LEVEL_THRESHOLDS = [
  5, 10, 15, 20, 25, 30, 35, 40, 45, 50,
  55, 60, 65, 70, 75, 80, 85, 90, 95, 100,
  105, 110, 115, 120, 125, 130, 135, 140, 145, 150,
  155, 160, 165, 170, 175, 180, 185, 190, 195, 200,
  205, 210, 215, 220, 225, 230, 235, 240, 245, 250,
  255, 260, 265, 270, 275, 280, 285, 290, 295, 300,
  305, 310, 315, 320, 325, 330, 335, 340, 345, 350,
  355, 360, 365, 370, 375, 380, 385, 390, 395, 400,
  405, 410, 415, 420, 425, 430, 435, 440, 445, 450,
  455, 460, 465, 470, 475, 480, 485, 490, 495, 500
];

function calculateLevel(totalExp) {
  let remainingExp = totalExp;
  let level = 1;
  for (let i = 0; i < LEVEL_THRESHOLDS.length - 1; i++) {
    const expNeeded = LEVEL_THRESHOLDS[i];
    if (remainingExp >= expNeeded) {
      remainingExp -= expNeeded;
      level = i + 2;
    } else break;
  }
  const nextLevelExp = level < LEVEL_THRESHOLDS.length ? LEVEL_THRESHOLDS[level - 1] : 0;
  return { level, currentExp: remainingExp, nextLevelExp };
}

// ---------- АВТОРИЗАЦИЯ ----------
app.post('/api/auth/telegram', async (req, res) => {
  try {
    const { user } = req.body;
    if (!user || !user.id) return res.status(400).json({ error: 'User data missing' });
    const userId = `user_${user.id}`;
    const username = user.username || `${user.first_name} ${user.last_name || ''}`.trim();
    const photoUrl = user.photo_url;

    let { data: existingUser, error: selectError } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .single();
    if (selectError && selectError.code !== 'PGRST116') throw selectError;

    if (!existingUser) {
      const { data: newUser, error: insertError } = await supabase
        .from('users')
        .insert([{
          id: userId, username, photo_url: photoUrl, level: 1,
          experience: 0, exp_points: 1, coins: 100, tickets: 0, ton: 0,
          style: null
        }])
        .select().single();
      if (insertError) throw insertError;
      existingUser = newUser;
    } else {
      await supabase.from('users')
        .update({ username, photo_url: photoUrl, updated_at: new Date() })
        .eq('id', userId);
    }

    const token = jwt.sign(
      { userId: existingUser.id, username: existingUser.username },
      JWT_SECRET, { expiresIn: '7d' }
    );
        const { level, currentExp, nextLevelExp } = calculateLevel(existingUser.experience);
    
    // ===== АВТООБНОВЛЕНИЕ УРОВНЯ И EXP_POINTS =====
    if (level > existingUser.level) {
      const expPointsGain = level - existingUser.level;
      const newExpPoints = existingUser.exp_points + expPointsGain;
      
      console.log(`📈 User ${userId} leveled up: ${existingUser.level} -> ${level}, exp_points: ${existingUser.exp_points} -> ${newExpPoints}`);
      
      await supabase.from('users')
        .update({ 
          level: level, 
          exp_points: newExpPoints, 
          updated_at: new Date() 
        })
        .eq('id', userId);
      
      existingUser.level = level;
      existingUser.exp_points = newExpPoints;
    }
    
    res.json({
      token,
      user: { ...existingUser, level, currentExp, nextLevelExp }
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- ПРОФИЛЬ ----------
app.get('/api/user/profile', authenticate, async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from('users').select('*').eq('id', req.user.userId).single();
    if (error) throw error;
    const { level, currentExp, nextLevelExp } = calculateLevel(user.experience);
    
    // ===== АВТООБНОВЛЕНИЕ УРОВНЯ И EXP_POINTS =====
    if (level > user.level) {
      const expPointsGain = level - user.level;
      const newExpPoints = user.exp_points + expPointsGain;
      
      console.log(`📈 User ${req.user.userId} leveled up: ${user.level} -> ${level}, exp_points: ${user.exp_points} -> ${newExpPoints}`);
      
      await supabase.from('users')
        .update({ 
          level: level, 
          exp_points: newExpPoints, 
          updated_at: new Date() 
        })
        .eq('id', req.user.userId);
      
      user.level = level;
      user.exp_points = newExpPoints;
    }
    
    res.json({ ...user, level, currentExp, nextLevelExp });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- СТИЛЬ ПОЛЬЗОВАТЕЛЯ ----------
app.get('/api/user/style', authenticate, async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from('users').select('style').eq('id', req.user.userId).single();
    if (error) throw error;
    res.json({ style: user.style });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/style', authenticate, async (req, res) => {
  try {
    const { style } = req.body;
    if (!style || (style !== 'striker' && style !== 'grappler')) {
      return res.status(400).json({ error: 'Invalid style' });
    }
    const { data: user, error: userError } = await supabase
      .from('users').select('style').eq('id', req.user.userId).single();
    if (userError) throw userError;
    if (user.style) return res.status(400).json({ error: 'Style already chosen' });
    const { error: updateError } = await supabase
      .from('users').update({ style }).eq('id', req.user.userId);
    if (updateError) throw updateError;
    res.json({ success: true, style });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- ТУРНИРЫ ----------
app.get('/api/tournaments', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('tournaments').select('*').order('date', { ascending: false });
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- БОЙЦЫ ТУРНИРА ----------
app.get('/api/tournaments/:id/fighters', async (req, res) => {
  try {
    const tournamentId = parseInt(req.params.id);
    if (isNaN(tournamentId)) return res.status(400).json({ error: 'Invalid tournament id' });
    const { data, error } = await supabase
      .from('fighters').select('*').eq('tournament_id', tournamentId);
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- СТАВКИ ----------
app.post('/api/bets', authenticate, async (req, res) => {
  try {
    const { tournamentId, betAmount, selections } = req.body;
    const userId = req.user.userId;

    if (!tournamentId || !betAmount || !selections || selections.length !== 5) {
      return res.status(400).json({ error: 'Invalid data: need 5 selections' });
    }
    const weightClasses = selections.map(s => s.weightClass);
    if (new Set(weightClasses).size !== 5) {
      return res.status(400).json({ error: 'All weight classes must be different' });
    }

    const { data: tournament, error: tournError } = await supabase
      .from('tournaments').select('status, league').eq('id', tournamentId).single();
    if (tournError) throw tournError;
    if (tournament.status !== 'upcoming') {
      return res.status(400).json({ error: 'Tournament is not open for betting' });
    }

    const { data: user, error: userError } = await supabase
      .from('users').select('coins').eq('id', userId).single();
    if (userError) throw userError;
    if (user.coins < betAmount) return res.status(400).json({ error: 'Not enough coins' });

    await supabase.from('users').update({ coins: user.coins - betAmount }).eq('id', userId);

    const totalDamage = selections.reduce((sum, sel) => {
      const dmg = calculateBaseDamage({
        Kd: sel.fighter.Kd || 0, Td: sel.fighter.Td || 0, Sub: sel.fighter.Sub || 0,
        Head: sel.fighter.Head || 0, Body: sel.fighter.Body || 0, Leg: sel.fighter.Leg || 0,
        'W/L': sel.fighter['W/L'] || 'lose', Method: sel.fighter.Method || '',
        weight_class: sel.weightClass
      });
      return sum + dmg;
    }, 0);

    const { data: bet, error: betError } = await supabase
      .from('bets').insert([{
        user_id: userId, tournament_id: tournamentId, bet_amount: betAmount,
        total_damage: totalDamage, selections: selections, cancelled: false, reward_accepted: false
      }]).select();

    if (betError) throw betError;

    // ===== АВТОМАТИЧЕСКОЕ СОЗДАНИЕ ЗАПИСЕЙ В ЛИГАХ =====
    console.log(`📊 [League] Creating league progress records for user ${userId}, tournament ${tournamentId}`);
    
    const { data: tierConfigs, error: configError } = await supabase
      .from('ranking_tiers_config')
      .select('*')
      .eq('league', tournament.league || 'UFC')
      .order('sort_order');
    
    if (configError) {
      console.error('❌ [League] Error loading tier configs:', configError);
    } else if (tierConfigs && tierConfigs.length > 0) {
      console.log(`📊 [League] Found ${tierConfigs.length} tiers for league ${tournament.league || 'UFC'}`);
      
      for (const config of tierConfigs) {
        const { data: existingProgress } = await supabase
          .from('user_league_progress')
          .select('id')
          .eq('user_id', userId)
          .eq('tournament_id', tournamentId)
          .eq('tier_name', config.tier_name)
          .maybeSingle();
        
        if (!existingProgress) {
          console.log(`📊 [League] Creating record for ${config.tier_name}`);
          
          const isContenders = config.tier_name === 'ufc_contenders' || config.tier_name.endsWith('_contenders');
          const initialLevels = isContenders ? config.tier_levels : 0;
          
          await supabase
            .from('user_league_progress')
            .insert({
              user_id: userId,
              tournament_id: tournamentId,
              tier_name: config.tier_name,
              tier_levels_remaining: initialLevels,
              ranking_points: 0
            });
          
          console.log(`✅ [League] Created ${config.tier_name} record with ${initialLevels} levels remaining`);
        }
      }
    } else {
      console.log(`📊 [League] No tier configs found, creating default Contenders record`);
      
      const { data: existingContenders } = await supabase
        .from('user_league_progress')
        .select('id')
        .eq('user_id', userId)
        .eq('tournament_id', tournamentId)
        .eq('tier_name', 'ufc_contenders')
        .maybeSingle();
      
      if (!existingContenders) {
        await supabase
          .from('user_league_progress')
          .insert({
            user_id: userId,
            tournament_id: tournamentId,
            tier_name: 'ufc_contenders',
            tier_levels_remaining: 3,
            ranking_points: 0
          });
        console.log(`✅ [League] Created default Contenders record`);
      }
    }

    res.json({ success: true, bet: bet[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/bets/user/:userId', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('bets').select('*').eq('user_id', req.params.userId);
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/bets/user/:userId/tournament/:tournamentId', async (req, res) => {
  try {
    const { userId, tournamentId } = req.params;
    console.log(`🔍 [DEBUG] Looking for bet: userId=${userId}, tournamentId=${tournamentId}`);
    
    const { data, error } = await supabase
      .from('bets')
      .select('*')
      .eq('user_id', userId)
      .eq('tournament_id', parseInt(tournamentId))
      .eq('cancelled', false)
      .order('created_at', { ascending: false })
      .limit(1);
    
    console.log(`🔍 [DEBUG] Found:`, data && data.length > 0 ? 'YES' : 'NO');
    
    if (error) throw error;
    
    const result = data && data.length > 0 ? data[0] : null;
    res.json(result);
  } catch (err) {
    console.error('❌ [DEBUG] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- УВЕДОМЛЕНИЯ ----------
app.get('/api/notifications', authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('notifications').select('*')
      .eq('user_id', req.user.userId).eq('claimed', false)
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/notifications/claim-all', authenticate, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { data: notifications, error: notifError } = await supabase
      .from('notifications').select('*')
      .eq('user_id', userId).eq('claimed', false);
    if (notifError) throw notifError;

    let totalCoins = 0, totalTickets = 0, totalExp = 0;
    for (const n of notifications) {
      if (n.type === 'tournament_reward') {
        totalCoins += n.data.coins || 0;
        totalTickets += n.data.tickets || 0;
        totalExp += n.data.experience || 0;
      } else if (n.type === 'bet_cancelled') {
        totalCoins += n.data.refundAmount || 0;
      }
    }

    if (totalCoins > 0 || totalTickets > 0 || totalExp > 0) {
      const { data: user, error: userError } = await supabase
        .from('users').select('coins, tickets, experience, level, exp_points')
        .eq('id', userId).single();
      if (userError) throw userError;

      const newCoins = user.coins + totalCoins;
      const newTickets = user.tickets + totalTickets;
      const newExp = user.experience + totalExp;

      const { level, currentExp, nextLevelExp } = calculateLevel(newExp);
      let newExpPoints = user.exp_points;
      if (level > user.level) newExpPoints += (level - user.level);

      await supabase.from('users').update({
        coins: newCoins, tickets: newTickets, experience: newExp,
        level: level, exp_points: newExpPoints
      }).eq('id', userId);
    }

    const ids = notifications.map(n => n.id);
    if (ids.length > 0) {
      await supabase.from('notifications').update({ claimed: true }).in('id', ids);
    }

    const { data: updatedUser } = await supabase
      .from('users').select('coins, tickets, experience').eq('id', userId).single();
    const { level, currentExp, nextLevelExp } = calculateLevel(updatedUser.experience);
    res.json({
      success: true,
      newCoins: updatedUser.coins,
      newTickets: updatedUser.tickets,
      newExp: updatedUser.experience,
      level,
      currentExp,
      nextLevelExp
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/notifications/:id/claim', authenticate, async (req, res) => {
  try {
    const notificationId = req.params.id;
    const userId = req.user.userId;

    const { data: notification, error: notifError } = await supabase
      .from('notifications').select('*')
      .eq('id', notificationId).eq('user_id', userId).eq('claimed', false).single();
    if (notifError) throw notifError;
    if (!notification) return res.status(404).json({ error: 'Notification not found' });
    if (notification.type !== 'tournament_reward') {
      return res.status(400).json({ error: 'Not a reward notification' });
    }

    const { coins, tickets, experience } = notification.data;
    const { data: user, error: userError } = await supabase
      .from('users').select('coins, tickets, experience, level, exp_points')
      .eq('id', userId).single();
    if (userError) throw userError;

    const newCoins = user.coins + (coins || 0);
    const newTickets = user.tickets + (tickets || 0);
    const newExp = user.experience + (experience || 0);

    const { level, currentExp, nextLevelExp } = calculateLevel(newExp);
    let newExpPoints = user.exp_points;
    if (level > user.level) newExpPoints += (level - user.level);

    await supabase.from('users').update({
      coins: newCoins, tickets: newTickets, experience: newExp,
      level: level, exp_points: newExpPoints
    }).eq('id', userId);

    await supabase.from('notifications').update({ claimed: true }).eq('id', notificationId);

    res.json({
      success: true, newCoins, newTickets, newExp,
      level, currentExp, nextLevelExp, expPoints: newExpPoints
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/notifications/:id/claim-refund', authenticate, async (req, res) => {
  try {
    const notificationId = req.params.id;
    const userId = req.user.userId;

    const { data: notification, error: notifError } = await supabase
      .from('notifications').select('*').eq('id', notificationId).eq('user_id', userId).single();
    if (notifError) throw notifError;
    if (notification.type !== 'bet_cancelled') {
      return res.status(400).json({ error: 'Not a refund notification' });
    }

    const refundAmount = notification.data.refundAmount || 0;
    if (refundAmount > 0) {
      await supabase.rpc('increment_coins', { user_id: userId, amount: refundAmount });
    }
    await supabase.from('notifications').update({ claimed: true }).eq('id', notificationId);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- ЛИДЕРБОРД ----------
app.get('/api/leaderboard/:tournamentId', async (req, res) => {
  try {
    const tournamentId = parseInt(req.params.tournamentId);
    const { data: bets, error: betsError } = await supabase
      .from('bets').select('user_id, total_damage, created_at')
      .eq('tournament_id', tournamentId).eq('cancelled', false)
      .order('total_damage', { ascending: false }).limit(100);
    if (betsError) throw betsError;

    const userIds = bets.map(b => b.user_id);
    const { data: users } = await supabase
  .from('users').select('id, username, style, level').in('id', userIds);

    const userMap = new Map(users.map(u => [u.id, u.username]));

    const leaderboard = bets.map((bet, index) => ({
      rank: index + 1,
      userId: bet.user_id,
      username: userMap.get(bet.user_id) || 'Unknown',
      style: users.find(u => u.id === bet.user_id)?.style || null,
      level: users.find(u => u.id === bet.user_id)?.level || 1,
      totalDamage: bet.total_damage,
      timestamp: bet.created_at
    }));
    res.json(leaderboard);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- ЛИДЕРБОРД ПО ЛИГАМ (PRO/ELITE/LEGEND) ----------
app.get('/api/leaderboard/:tournamentId/:tierName', async (req, res) => {
  try {
    const tournamentId = parseInt(req.params.tournamentId);
    const { tierName } = req.params;
    
    if (isNaN(tournamentId)) {
      return res.status(400).json({ error: 'Invalid tournament id' });
    }
    
    const validTiers = ['ufc_pro', 'ufc_elite', 'ufc_legend'];
    if (!validTiers.includes(tierName)) {
      return res.status(400).json({ error: 'Invalid tier name' });
    }
    
    const { data: progress, error: progressError } = await supabase
      .from('user_league_progress')
      .select('user_id, ranking_points')
      .eq('tournament_id', tournamentId)
      .eq('tier_name', tierName)
      .gt('ranking_points', 0)
      .order('ranking_points', { ascending: false })
      .limit(100);
    
    if (progressError) throw progressError;
    
    const userIds = progress.map(p => p.user_id);
    
    const { data: users, error: usersError } = await supabase
      .from('users')
      .select('id, username, style, level')
      .in('id', userIds);
    
    if (usersError) throw usersError;
    
    const { data: bets } = await supabase
      .from('bets')
      .select('user_id, selections, total_damage')
      .eq('tournament_id', tournamentId)
      .eq('cancelled', false)
      .in('user_id', userIds);
    
    const { data: userAbilitiesData } = await supabase
      .from('user_abilities')
      .select('user_id, ability_id, current_level')
      .in('user_id', userIds)
      .gt('current_level', 0);
    
    const abilityIds = [...new Set(userAbilitiesData?.map(ua => ua.ability_id) || [])];
    const { data: abilitiesInfo } = await supabase
      .from('abilities')
      .select('*')
      .in('id', abilityIds);
    
    const { data: abilityLevels } = await supabase
      .from('ability_levels')
      .select('*')
      .in('ability_id', abilityIds);
    
    const userAbilitiesMap = new Map();
    userAbilitiesData?.forEach(ua => {
      if (!userAbilitiesMap.has(ua.user_id)) {
        userAbilitiesMap.set(ua.user_id, []);
      }
      const ability = abilitiesInfo?.find(a => a.id === ua.ability_id);
      const levelData = abilityLevels?.find(l => l.ability_id === ua.ability_id && l.level === ua.current_level);
      if (ability) {
        userAbilitiesMap.get(ua.user_id).push({
          ...ability,
          current_level: ua.current_level,
          level_data: levelData || null
        });
      }
    });
    
    const allFighterNames = [];
    bets?.forEach(bet => {
      bet.selections?.forEach(sel => {
        if (sel?.fighter?.Fighter) {
          allFighterNames.push(sel.fighter.Fighter);
        }
      });
    });
    
    const uniqueFighterNames = [...new Set(allFighterNames)];
    let fightersData = [];
    if (uniqueFighterNames.length > 0) {
      const { data: fighters } = await supabase
        .from('fighters')
        .select('*')
        .eq('tournament_id', tournamentId)
        .in('fighter_name', uniqueFighterNames);
      fightersData = fighters || [];
    }
    
    const pvpDamageMap = new Map();
    
    for (const bet of bets || []) {
      const userAbilities = userAbilitiesMap.get(bet.user_id) || [];
      const selections = bet.selections || [];
      
      if (selections.length === 0) {
        pvpDamageMap.set(bet.user_id, 0);
        continue;
      }
      
      const { cards: enhancedCards } = applyPassiveAbilities(
        selections.map(sel => ({ ...sel, fighter: { ...sel.fighter } })),
        userAbilities,
        fightersData
      );
      
      const totalPvpDamage = enhancedCards.reduce((sum, card) => sum + (card.fighter['Total Damage'] || 0), 0);
      pvpDamageMap.set(bet.user_id, totalPvpDamage);
    }
    
    const userMap = new Map(users.map(u => [u.id, { 
      username: u.username, 
      style: u.style, 
      level: u.level 
    }]));
    
    const leaderboard = progress.map((item, index) => ({
      rank: index + 1,
      userId: item.user_id,
      username: userMap.get(item.user_id)?.username || 'Unknown',
      style: userMap.get(item.user_id)?.style || null,
      level: userMap.get(item.user_id)?.level || 1,
      totalDamage: item.ranking_points,
      pvpDamage: pvpDamageMap.get(item.user_id) || 0,
      timestamp: null
    }));
    
    console.log(`📊 Leaderboard for ${tierName}:`, leaderboard.slice(0, 3).map(l => ({ username: l.username, pvpDamage: l.pvpDamage })));
    
    res.json(leaderboard);
  } catch (err) {
    console.error('❌ Leaderboard error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- СИНХРОНИЗАЦИЯ ОТ ПАРСЕРА ----------
app.post('/api/tournaments/sync', async (req, res) => {
  try {
    const { tournament, fighters, is_completed } = req.body;
    console.log(`📥 Sync request for "${tournament.name}", fighters: ${fighters?.length || 0}, completed: ${is_completed}`);

        // ===== ИЩЕМ ТУРНИР ПО ДАТЕ + ЛИГЕ (название может меняться при замене бойца) =====
    let { data: dbTournament, error: findError } = await supabase
      .from('tournaments')
      .select('*')
      .eq('date', tournament.date)
      .eq('league', tournament.league || 'UFC')
      .maybeSingle();

    // Если не нашли по дате — ищем по названию (обратная совместимость)
    if (!dbTournament) {
      const { data: byName, error: nameError } = await supabase
        .from('tournaments')
        .select('*')
        .eq('name', tournament.name)
        .maybeSingle();
      if (nameError) throw nameError;
      dbTournament = byName;
    }

    if (!dbTournament) {
      // Создаём новый турнир
      const { data: newT, error: insertError } = await supabase
        .from('tournaments').insert([{ ...tournament, status: is_completed ? 'completed' : 'upcoming' }])
        .select().single();
      if (insertError) throw insertError;
      dbTournament = newT;
      console.log(`🆕 Created tournament id=${dbTournament.id}`);
    } else {
      // ===== ОБНОВЛЯЕМ СУЩЕСТВУЮЩИЙ ТУРНИР (включая название) =====
      const newStatus = is_completed ? 'completed' : 'upcoming';
      const updateData = {};
      
      // Обновляем название, если оно изменилось
      if (dbTournament.name !== tournament.name) {
        console.log(`📝 Tournament name changed: "${dbTournament.name}" → "${tournament.name}"`);
        updateData.name = tournament.name;
      }
      
      // Обновляем статус, если он изменился
      if (dbTournament.status !== newStatus) {
        updateData.status = newStatus;
        console.log(`✅ Status updated: ${dbTournament.status} → ${newStatus}`);
      }
      
      // Обновляем дату (если нужно)
      if (dbTournament.date !== tournament.date) {
        updateData.date = tournament.date;
        console.log(`📅 Date updated: ${dbTournament.date} → ${tournament.date}`);
      }
      
      if (Object.keys(updateData).length > 0) {
        const { error: updateError } = await supabase
          .from('tournaments')
          .update(updateData)
          .eq('id', dbTournament.id);
        
        if (updateError) {
          console.error(`❌ Failed to update tournament:`, updateError);
        } else {
          Object.assign(dbTournament, updateData);
          console.log(`✅ Tournament updated: id=${dbTournament.id}`);
        }
      }
      
      console.log(`♻️ Existing tournament id=${dbTournament.id}, status=${dbTournament.status}`);
    }

    let insertedCount = 0;
    for (const f of fighters) {
      const { data: existing } = await supabase
        .from('fighters').select('id')
        .eq('tournament_id', dbTournament.id)
        .eq('fighter_name', f.Fighter)
        .maybeSingle();

      const totalDamage = calculateBaseDamage({
        Kd: f.Kd || 0, Td: f.Td || 0, Sub: f.Sub || 0,
        Head: f.Head || 0, Body: f.Body || 0, Leg: f.Leg || 0,
        'W/L': f['W/L'] || 'lose', Method: f.Method || '',
        weight_class: f['Weight class'] || ''
      });

      const fighterData = {
        tournament_id: dbTournament.id,
        fighter_name: f.Fighter,
        weight_class: f['Weight class'],
        fight_id: safeNumber(f.Fight_ID),
        wl: f['W/L']?.toLowerCase() || null,
        total_damage: totalDamage,
        method: f.Method || '',
        round: safeNumber(f.Round),
        time: f.Time || '',
        str: safeNumber(f.Str),
        td: safeNumber(f.Td),
        sub: safeNumber(f.Sub),
        head: safeNumber(f.Head),
        body: safeNumber(f.Body),
        leg: safeNumber(f.Leg),
        kd: safeNumber(f.Kd)
      };

      if (existing) {
        const { error } = await supabase
          .from('fighters').update(fighterData).eq('id', existing.id);
        if (!error) insertedCount++;
      } else {
        const { error } = await supabase
          .from('fighters').insert([fighterData]);
        if (!error) insertedCount++;
      }
    }
        console.log(`✅ Inserted/updated ${insertedCount} fighters`);

console.log('🔍 Checking for fighter replacements...');
const { data: activeBets, error: betsError } = await supabase
  .from('bets')
  .select('*')
  .eq('tournament_id', dbTournament.id)
  .eq('cancelled', false);

if (betsError) {
  console.error('Error loading active bets:', betsError);
} else if (activeBets && activeBets.length > 0) {
  for (const bet of activeBets) {
    if (bet.rewards_created) continue;
    
    const selections = bet.selections;
    let hasReplacement = false;
    const replacedFighters = [];

    for (const sel of selections) {
      const fighterExists = fighters.find(f => f.Fighter === sel.fighter.Fighter);
      if (!fighterExists) {
        hasReplacement = true;
        replacedFighters.push({
          originalFighter: sel.fighter.Fighter,
          weightClass: sel.weightClass
        });
      }
    }

    if (hasReplacement) {
      console.log(`  ⚠️ Bet ${bet.id} has ${replacedFighters.length} replaced fighter(s):`, replacedFighters.map(f => f.originalFighter).join(', '));
      
      await supabase.from('bets').update({ cancelled: true }).eq('id', bet.id);
      
      await supabase.from('notifications').insert({
        user_id: bet.user_id,
        type: 'bet_cancelled',
        tournament_name: dbTournament.name,
        data: {
          refundAmount: bet.bet_amount,
          cancelledFighters: replacedFighters,
          message: 'Fighter(s) have been replaced. Please make a new bet.'
        }
      });
      
      console.log(`  ✅ Bet ${bet.id} cancelled, refund: ${bet.bet_amount} coins`);
    }
  }
}

const newFighterNames = fighters.map(f => f.Fighter);
if (newFighterNames.length > 0) {
  const { data: existingFighters } = await supabase
    .from('fighters')
    .select('id, fighter_name')
    .eq('tournament_id', dbTournament.id);
  
  const fightersToDelete = existingFighters?.filter(
    f => !newFighterNames.includes(f.fighter_name)
  ) || [];
  
  if (fightersToDelete.length > 0) {
    const idsToDelete = fightersToDelete.map(f => f.id);
    console.log(`🗑️ Removing ${idsToDelete.length} fighters no longer in tournament:`, fightersToDelete.map(f => f.fighter_name).join(', '));
    
    const { error: deleteError } = await supabase
      .from('fighters')
      .delete()
      .in('id', idsToDelete);
    
    if (deleteError) {
      console.error('Error deleting old fighters:', deleteError);
    } else {
      console.log(`✅ Removed ${idsToDelete.length} old fighters`);
    }
  }
}

    if (is_completed) {
      console.log('🏁 Tournament completed, processing bets...');
      const { data: completedBets } = await supabase
        .from('bets').select('*')
        .eq('tournament_id', dbTournament.id)
        .eq('cancelled', false);

      for (const bet of completedBets) {
        if (bet.rewards_created) continue;

        const selections = bet.selections;
        let winners = 0;
        let totalDamage = 0;
        const updatedSelections = [];

        for (const sel of selections) {
          const fighterData = fighters.find(f => f.Fighter === sel.fighter.Fighter);
          if (fighterData) {
            const newTotalDamage = calculateBaseDamage({
              Kd: fighterData.Kd || 0, Td: fighterData.Td || 0, Sub: fighterData.Sub || 0,
              Head: fighterData.Head || 0, Body: fighterData.Body || 0, Leg: fighterData.Leg || 0,
              'W/L': fighterData['W/L'] || 'lose', Method: fighterData.Method || '',
              weight_class: fighterData['Weight class'] || ''
            });

            const enriched = {
              ...sel,
              fighter: {
                ...sel.fighter,
                'W/L': fighterData['W/L']?.toLowerCase(),
                'Total Damage': newTotalDamage,
                Method: fighterData.Method,
                Round: fighterData.Round,
                Time: fighterData.Time,
                Str: fighterData.Str,
                Td: fighterData.Td,
                Sub: fighterData.Sub
              }
            };
            updatedSelections.push(enriched);
            totalDamage += newTotalDamage;
            if (fighterData['W/L']?.toLowerCase() === 'win') winners++;
          }
        }

        if (updatedSelections.length === 5) {
          const coins = winners * Math.floor(bet.bet_amount * 2 / 5);
          const exp = winners * 5;
          const tickets = winners;

          // ===== FIGHT PASS: Умножаем опыт =====
          const userExpMultiplier = await getUserExpMultiplier(bet.user_id);
          const actualExp = Math.round(exp * userExpMultiplier);

          await supabase.from('notifications').insert({
            user_id: bet.user_id,
            type: 'tournament_reward',
            tournament_name: dbTournament.name,
            data: { coins, tickets, experience: actualExp, winners: updatedSelections.filter(s => s.fighter['W/L'] === 'win'), allSelections: updatedSelections }
          });

          await supabase.from('bets').update({
            total_damage: totalDamage,
            reward_coins: coins,
            reward_exp: exp,
            selections: updatedSelections,
            rewards_created: true
          }).eq('id', bet.id);
        } else {
          await supabase.from('bets').update({ cancelled: true }).eq('id', bet.id);
          await supabase.from('notifications').insert({
            user_id: bet.user_id,
            type: 'bet_cancelled',
            tournament_name: dbTournament.name,
            data: {
              refundAmount: bet.bet_amount,
              cancelledFighters: selections.filter(s => !fighters.find(f => f.Fighter === s.fighter.Fighter)).map(s => ({
                originalFighter: s.fighter.Fighter,
                weightClass: s.weightClass
              }))
            }
          });
        }
      }
    }

    res.json({ success: true });
  } catch (err) {
    console.error('❌ Sync error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Пересчёт урона по имени турнира (вызывается парсером)
app.post('/api/tournaments/recalculate', async (req, res) => {
  try {
    const { tournament_name } = req.body;

    if (!tournament_name) {
      return res.status(400).json({ error: 'tournament_name is required' });
    }

    console.log(`🔄 Recalculate requested for: "${tournament_name}"`);

    const { data: tournament, error: findError } = await supabase
      .from('tournaments').select('id').eq('name', tournament_name).single();

    if (findError || !tournament) {
      console.log(`❌ Tournament not found: "${tournament_name}"`);
      return res.status(404).json({ error: 'Tournament not found' });
    }

    const tournamentId = tournament.id;
    console.log(`📋 Found tournament id=${tournamentId}`);

    const { data: fighters, error: fightersError } = await supabase
      .from('fighters').select('*').eq('tournament_id', tournamentId);

    if (fightersError) throw fightersError;

    let updatedCount = 0;
    for (const fighter of fighters) {
      const newTotalDamage = calculateBaseDamage({
        Kd: fighter.kd, Td: fighter.td, Sub: fighter.sub,
        Head: fighter.head, Body: fighter.body, Leg: fighter.leg,
        'W/L': fighter.wl || 'lose', Method: fighter.method || '',
        weight_class: fighter.weight_class || ''
      });

      const { error: updateError } = await supabase
        .from('fighters').update({ total_damage: newTotalDamage }).eq('id', fighter.id);

      if (!updateError) updatedCount++;
    }

    console.log(`✅ Recalculated ${updatedCount}/${fighters.length} fighters`);

    const { data: bets } = await supabase
      .from('bets').select('id, selections')
      .eq('tournament_id', tournamentId).eq('cancelled', false);

    for (const bet of bets) {
      const selections = bet.selections;
      let newTotalDamage = 0;
      const updatedSelections = [];

      for (const sel of selections) {
        const fighterData = fighters.find(f => f.fighter_name === sel.fighter.Fighter);
        if (fighterData) {
          const newFighterDamage = fighterData.total_damage;
          newTotalDamage += newFighterDamage;
          updatedSelections.push({
            ...sel,
            fighter: { ...sel.fighter, 'Total Damage': newFighterDamage }
          });
        }
      }

      if (updatedSelections.length === 5) {
        await supabase
          .from('bets')
          .update({ total_damage: newTotalDamage, selections: updatedSelections })
          .eq('id', bet.id);
      }
    }

    res.json({ success: true, updated: updatedCount, tournamentId });
  } catch (err) {
    console.error('❌ Recalculate error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- ПЕРЕСЧЁТ УРОНА ДЛЯ ВСЕХ БОЙЦОВ ТУРНИРА ----------
app.post('/api/tournaments/:id/recalculate', async (req, res) => {
  try {
    const tournamentId = parseInt(req.params.id);
    if (isNaN(tournamentId)) return res.status(400).json({ error: 'Invalid tournament id' });

    console.log(`🔄 Recalculating damage for tournament ${tournamentId}...`);

    const { data: fighters, error: fightersError } = await supabase
      .from('fighters').select('*').eq('tournament_id', tournamentId);

    if (fightersError) throw fightersError;

    let updatedCount = 0;
    for (const fighter of fighters) {
      const newTotalDamage = calculateBaseDamage({
        Kd: fighter.kd, Td: fighter.td, Sub: fighter.sub,
        Head: fighter.head, Body: fighter.body, Leg: fighter.leg,
        'W/L': fighter.wl || 'lose', Method: fighter.method || '',
        weight_class: fighter.weight_class || ''
      });

      const { error: updateError } = await supabase
        .from('fighters').update({ total_damage: newTotalDamage }).eq('id', fighter.id);

      if (!updateError) updatedCount++;
    }

    console.log(`✅ Recalculated ${updatedCount}/${fighters.length} fighters`);

    const { data: bets } = await supabase
      .from('bets').select('id, selections')
      .eq('tournament_id', tournamentId).eq('cancelled', false);

    for (const bet of bets) {
      const selections = bet.selections;
      let newTotalDamage = 0;
      const updatedSelections = [];

      for (const sel of selections) {
        const fighterData = fighters.find(f => f.fighter_name === sel.fighter.Fighter);
        if (fighterData) {
          const newFighterDamage = fighterData.total_damage;
          newTotalDamage += newFighterDamage;
          updatedSelections.push({
            ...sel,
            fighter: { ...sel.fighter, 'Total Damage': newFighterDamage }
          });
        }
      }

      if (updatedSelections.length === 5) {
        await supabase
          .from('bets')
          .update({ total_damage: newTotalDamage, selections: updatedSelections })
          .eq('id', bet.id);
      }
    }

    res.json({ success: true, updated: updatedCount });
  } catch (err) {
    console.error('❌ Recalculate error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- ФУНКЦИЯ ОПРЕДЕЛЕНИЯ СТИЛЯ БОЙЦА ----------
function getFighterStyle(str, td, sub) {
  const tdSubSum = td + sub;
  if (tdSubSum >= 2 && str < 50) return 'grappler';
  if (str >= 50 && tdSubSum < 2) return 'striker';
  if (str >= 50 && tdSubSum >= 2) return 'universal';
  return 'simple';
}

// ---------- ФУНКЦИЯ РАСЧЁТА БАЗОВОГО УРОНА (использует коэффициенты из БД) ----------
function calculateBaseDamage(fighterData, customHeadCoef = null, customBodyCoef = null, customLegCoef = null) {
  const kd = safeNumber(fighterData.Kd || fighterData.kd);
  const td = safeNumber(fighterData.Td || fighterData.td);
  const sub = safeNumber(fighterData.Sub || fighterData.sub);
  const head = safeNumber(fighterData.Head || fighterData.head);
  const body = safeNumber(fighterData.Body || fighterData.body);
  const leg = safeNumber(fighterData.Leg || fighterData.leg);
  const wl = (fighterData['W/L'] || fighterData.wl || 'lose').toLowerCase();
  const method = (fighterData.Method || fighterData.method || '').toUpperCase();
  const weightClass = fighterData.weight_class || fighterData['Weight class'] || '';
  
  if (head === 0 && body === 0 && leg === 0 && kd === 0 && td === 0 && sub === 0) {
    return safeNumber(fighterData['Total Damage'] || fighterData.total_damage);
  }
  
  const KD_COEF = getCoef('KD_COEF') || 25.0;
  const TD_COEF = getCoef('TD_COEF') || 10.0;
  const SUB_COEF = getCoef('SUB_COEF') || 15.0;
  const HEAD_COEF = getCoef('HEAD_COEF') || 1.0;
  const BODY_COEF = getCoef('BODY_COEF') || 0.9;
  const LEG_COEF = getCoef('LEG_COEF') || 0.8;
  const WIN_COEF = getCoef('WIN_COEF') || 1.0;
  const LOSE_COEF = getCoef('LOSE_COEF') || 0.7;
  const DRAW_COEF = getCoef('DRAW_COEF') || 0.9;
  const KD_BONUS_WIN = getCoef('KD_BONUS_WIN') || 40.0;
  const SUB_BONUS_WIN = getCoef('SUB_BONUS_WIN') || 35.0;
  
  let kdBonus = 0, subBonus = 0;
  if (wl === 'win') {
    if (method.includes('KO') || method.includes('TKO')) kdBonus = KD_BONUS_WIN;
    else if (method.includes('SUB')) subBonus = SUB_BONUS_WIN;
  }
  
  let wkCoef = LOSE_COEF;
  if (wl === 'win') wkCoef = WIN_COEF;
  else if (wl === 'draw') wkCoef = DRAW_COEF;
  
  const headCoef = customHeadCoef !== null ? customHeadCoef : HEAD_COEF;
  const bodyCoef = customBodyCoef !== null ? customBodyCoef : BODY_COEF;
  const legCoef = customLegCoef !== null ? customLegCoef : LEG_COEF;
  const weightCoef = getWeightCoefficient(weightClass);
  
  const total = (
    kd * KD_COEF + kdBonus +
    td * TD_COEF +
    sub * SUB_COEF + subBonus +
    head * headCoef +
    body * bodyCoef +
    leg * legCoef
  ) * wkCoef * weightCoef;
  
  return Math.round(total);
}

// ---------- ФУНКЦИЯ ПРИМЕНЕНИЯ PASSIVE СПОСОБНОСТЕЙ ----------
function applyPassiveAbilities(cards, userAbilities, fightersData) {
  if (!userAbilities || userAbilities.length === 0) {
    console.log('⚠️ No abilities to apply');
    return { cards, healthBonus: 0 };
  }
  
  const skillBonuses = {
    HEAD_COEF: 0,
    STYLE_STRIKER: 0,
    STYLE_GRAPPLER: 0,
    healthBonus: 0,
    LEG_COEF: 0,      // ← НОВОЕ
    BODY_COEF: 0,     // ← НОВОЕ
    TD_COEF: 0,       // ← НОВОЕ
    SUB_COEF: 0       // ← НОВОЕ
  };
  
  console.log('🔧 Collecting bonuses from abilities:');
  userAbilities.forEach(ability => {
    if (ability.type === 'passive' && ability.level_data) {
      const data = ability.level_data;
      console.log(`  📋 ${ability.name} (level ${ability.current_level}):`, {
        striker_damage_bonus: data.striker_damage_bonus,
        head_damage_bonus: data.head_damage_bonus,
        grappler_damage_bonus: data.grappler_damage_bonus,
        health_bonus: data.health_bonus
      });
      
      if (data.striker_damage_bonus) {
        skillBonuses.STYLE_STRIKER += data.striker_damage_bonus;
        console.log(`    ✅ strikerDamageBonus +${data.striker_damage_bonus}% = ${skillBonuses.STYLE_STRIKER}%`);
      }
      if (data.grappler_damage_bonus) {
        skillBonuses.STYLE_GRAPPLER += data.grappler_damage_bonus;
        console.log(`    ✅ grapplerDamageBonus +${data.grappler_damage_bonus}% = ${skillBonuses.STYLE_GRAPPLER}%`);
      }
      if (data.head_damage_bonus) {
        skillBonuses.HEAD_COEF += data.head_damage_bonus;
        console.log(`    ✅ headDamageBonus +${data.head_damage_bonus}% = ${skillBonuses.HEAD_COEF}%`);
      }
      if (data.health_bonus) {
        skillBonuses.healthBonus += data.health_bonus;
        console.log(`    ✅ healthBonus +${data.health_bonus}% = ${skillBonuses.healthBonus}%`);
      }

            // ===== НОВЫЕ БОНУСЫ =====
      if (data.leg_damage_bonus) {
        skillBonuses.LEG_COEF = (skillBonuses.LEG_COEF || 0) + data.leg_damage_bonus;
        console.log(`    ✅ legDamageBonus +${data.leg_damage_bonus}% = ${skillBonuses.LEG_COEF}%`);
      }
      if (data.body_damage_bonus) {
        skillBonuses.BODY_COEF = (skillBonuses.BODY_COEF || 0) + data.body_damage_bonus;
        console.log(`    ✅ bodyDamageBonus +${data.body_damage_bonus}% = ${skillBonuses.BODY_COEF}%`);
      }
      if (data.takedown_damage_bonus) {
        skillBonuses.TD_COEF = (skillBonuses.TD_COEF || 0) + data.takedown_damage_bonus;
        console.log(`    ✅ takedownDamageBonus +${data.takedown_damage_bonus}% = ${skillBonuses.TD_COEF}%`);
      }
      if (data.submission_damage_bonus) {
        skillBonuses.SUB_COEF = (skillBonuses.SUB_COEF || 0) + data.submission_damage_bonus;
        console.log(`    ✅ submissionDamageBonus +${data.submission_damage_bonus}% = ${skillBonuses.SUB_COEF}%`);
      }

    }
  });
  
  console.log('📦 Total bonuses collected:', skillBonuses);
  
  const modifiedCards = cards.map(selection => {
    const fighter = { ...selection.fighter };
    const str = safeNumber(fighter.Str);
    const td = safeNumber(fighter.Td);
    const sub = safeNumber(fighter.Sub);
    const fighterStyle = getFighterStyle(str, td, sub);
    
    const fullFighterData = fightersData?.find(f => f.fighter_name === fighter.Fighter) || fighter;
    
    if (!fullFighterData || (safeNumber(fullFighterData.Head || fullFighterData.head) === 0 && 
        safeNumber(fullFighterData.Body || fullFighterData.body) === 0 && 
        safeNumber(fullFighterData.Leg || fullFighterData.leg) === 0)) {
      console.log(`  ⚠️ Skipping ${fighter.Fighter} - no detailed data`);
      return selection;
    }
    
    const kd = safeNumber(fullFighterData.Kd || fullFighterData.kd);
    const fighterTd = safeNumber(fullFighterData.Td || fullFighterData.td);
    const fighterSub = safeNumber(fullFighterData.Sub || fullFighterData.sub);
    const head = safeNumber(fullFighterData.Head || fullFighterData.head);
    const body = safeNumber(fullFighterData.Body || fullFighterData.body);
    const leg = safeNumber(fullFighterData.Leg || fullFighterData.leg);
    const wl = (fullFighterData['W/L'] || fullFighterData.wl || 'lose').toLowerCase();
    const method = (fullFighterData.Method || fullFighterData.method || '').toUpperCase();
    const weightClass = fullFighterData.weight_class || fullFighterData['Weight class'] || '';
    
    //console.log(`🔎 Fighter ${fighter.Fighter}: Str=${str}, Td=${td}, Sub=${sub}, style=${fighterStyle}`);
    
    const baseHeadCoef = getCoef('HEAD_COEF') || 1.0;
    const PvPHeadCoef = baseHeadCoef * (1 + skillBonuses.HEAD_COEF / 100);
    if (skillBonuses.HEAD_COEF > 0) {
      console.log(`  ✅ Head coefficient: ${baseHeadCoef} -> ${PvPHeadCoef.toFixed(2)} (+${skillBonuses.HEAD_COEF}%)`);
    }
    
    const baseKDBonus = getCoef('KD_BONUS_WIN') || 40.0;
    const baseSUBBonus = getCoef('SUB_BONUS_WIN') || 35.0;
    let PvPKdBonus = 0, PvPSubBonus = 0;
    if (wl === 'win') {
      if (method.includes('KO') || method.includes('TKO')) PvPKdBonus = baseKDBonus;
      else if (method.includes('SUB')) PvPSubBonus = baseSUBBonus;
    }
    
    const baseWinCoef = getCoef('WIN_COEF') || 1.0;
    const baseLoseCoef = getCoef('LOSE_COEF') || 0.7;
    const baseDrawCoef = getCoef('DRAW_COEF') || 0.9;
    let PvPWkCoef = baseLoseCoef;
    if (wl === 'win') PvPWkCoef = baseWinCoef;
    else if (wl === 'draw') PvPWkCoef = baseDrawCoef;
    
    const PvPWeightCoef = getWeightCoefficient(weightClass);
    
    let PvPStyleCoef = 1.0;
    if (fighterStyle === 'striker') {
      PvPStyleCoef = 1 + skillBonuses.STYLE_STRIKER / 100;
      console.log(`  ✅ Striker style bonus: ${PvPStyleCoef}`);
    } else if (fighterStyle === 'grappler') {
      PvPStyleCoef = 1 + skillBonuses.STYLE_GRAPPLER / 100;
      console.log(`  ✅ Grappler style bonus: ${PvPStyleCoef}`);
    } else if (fighterStyle === 'universal') {
      PvPStyleCoef = 1 + (skillBonuses.STYLE_STRIKER + skillBonuses.STYLE_GRAPPLER) / 100;
      console.log(`  ✅ Universal style bonus: ${PvPStyleCoef}`);
    }
    
        const baseDamage = calculateBaseDamage(fullFighterData);
    const PvPTotal = Math.round((
      kd * (getCoef('KD_COEF') || 25.0) + PvPKdBonus +
      fighterTd * (getCoef('TD_COEF') || 10.0) * (1 + (skillBonuses.TD_COEF || 0) / 100) +
      fighterSub * (getCoef('SUB_COEF') || 15.0) * (1 + (skillBonuses.SUB_COEF || 0) / 100) +
      head * PvPHeadCoef +
      body * (getCoef('BODY_COEF') || 0.9) * (1 + (skillBonuses.BODY_COEF || 0) / 100) +
      leg * (getCoef('LEG_COEF') || 0.8) * (1 + (skillBonuses.LEG_COEF || 0) / 100)
    ) * PvPWkCoef * PvPWeightCoef * PvPStyleCoef);
    
    //console.log(`  📊 ${fighter.Fighter}: base=${baseDamage}, PvP=${PvPTotal}`);
    
    return {
      ...selection,
      fighter: {
        ...fighter,
        'Total Damage': PvPTotal,
        'Head': head,
        'Body': body,
        'Leg': leg
      }
    };
  });
  
  return { cards: modifiedCards, healthBonus: skillBonuses.healthBonus };
}

// ---------- ФУНКЦИИ COMBO (с поддержкой Universal = джокер) ----------

// ========== НОВАЯ ЛОГИКА COMBO (ИЗ БД) ==========

function matchesCombo(ability, styles) {
  // Если это не комбо или нет условий — пропускаем
  if (ability.type !== 'combo') return false;
  if (!ability.combo_required_style || !ability.combo_required_count) {
    console.warn(`⚠️ Combo ability "${ability.name}" is missing DB configuration!`);
    return false;
  }

  const requiredCount = ability.combo_required_count;
  const requiredStyle = ability.combo_required_style;
  const lastStyles = styles.slice(-requiredCount);
  
  if (lastStyles.length < requiredCount) return false;

  return lastStyles.every(s => {
    // Universal считается как Striker и как Grappler (джокер)
    if (s === 'universal') return true; 
    
    // Если требуется Simple — проверяем exact match
    if (requiredStyle === 'simple') return s === 'simple';
    
    // Для остальных — прямое совпадение
    return s === requiredStyle;
  });
}

function checkCombo(abilities, cardHistory, comboActivated) {
  if (comboActivated) return null;
  
  const styles = cardHistory.map(c => c.style);
  
  // Сортируем: сначала комбо с большим required_count (3-карточные > 2-карточные)
  const sortedAbilities = [...abilities].sort((a, b) => 
    (b.combo_required_count || 0) - (a.combo_required_count || 0)
  );
  
  for (const ability of sortedAbilities) {
    if (matchesCombo(ability, styles)) {
      console.log(`  🎯 COMBO detected: ${ability.name} (${ability.combo_required_count}x ${ability.combo_required_style})`);
      return {
        name: ability.name,
        damageMultiplier: ability.level_data.damage_multiplier || 1.0,
        hitCount: ability.level_data.hit_count || 1,
        blockIncomingPercent: ability.level_data.block_incoming || 0,
        reflectIncomingPercent: ability.level_data.reflect_incoming_percent || 0
      };
    }
  }
  
  return null;
}

function getCardStyle(card) {
  const str = safeNumber(card.fighter.Str);
  const td = safeNumber(card.fighter.Td);
  const sub = safeNumber(card.fighter.Sub);
  return getFighterStyle(str, td, sub);
}

function calculateBattleScript(userCards, rivalCards, allTournamentWeightClasses, userHealthBonus = 0, rivalHealthBonus = 0, userComboAbilities = [], rivalComboAbilities = [], userAllAbilities = [], rivalAllAbilities = []) {
  const events = [];
  const baseHealth = 1000;

    

  let currentUserHealth = baseHealth + Math.round(baseHealth * (userHealthBonus / 100));
  let currentRivalHealth = baseHealth + Math.round(baseHealth * (rivalHealthBonus / 100));
  
  console.log(`❤️ User health: ${currentUserHealth} (base: ${baseHealth}, bonus: ${userHealthBonus}%)`);
  console.log(`❤️ Rival health: ${currentRivalHealth} (base: ${baseHealth}, bonus: ${rivalHealthBonus}%)`);
  
  let currentUserCards = [], currentRivalCards = [];
  let userCardHistory = [], rivalCardHistory = [];
  let availableClasses = [...allTournamentWeightClasses], usedClasses = [];
  let userComboActivated = false, rivalComboActivated = false;

    // ===== НОВЫЕ ПАССИВКИ: Cutman, Adaptation, Defense =====
  let userCutmanRegen = 0;
  let userAdaptationBoost = 0;
  let userDefenseBlock = 0;
  
  userAllAbilities.forEach(ability => {
    if (ability.type === 'passive' && ability.level_data) {
      if (ability.level_data.health_regen_percent) userCutmanRegen += ability.level_data.health_regen_percent;
      if (ability.level_data.damage_boost_per_round) userAdaptationBoost += ability.level_data.damage_boost_per_round;
      if (ability.level_data.damage_block_per_round) userDefenseBlock += ability.level_data.damage_block_per_round;
    }
  });
  
  let rivalCutmanRegen = 0;
  let rivalAdaptationBoost = 0;
  let rivalDefenseBlock = 0;
  
  rivalAllAbilities.forEach(ability => {
    if (ability.type === 'passive' && ability.level_data) {
      if (ability.level_data.health_regen_percent) rivalCutmanRegen += ability.level_data.health_regen_percent;
      if (ability.level_data.damage_boost_per_round) rivalAdaptationBoost += ability.level_data.damage_boost_per_round;
      if (ability.level_data.damage_block_per_round) rivalDefenseBlock += ability.level_data.damage_block_per_round;
    }
  });

  events.push({ type: 'countdown' });

  for (let round = 1; round <= 5; round++) {
    // ===== CUTMAN (лечение в начале раунда, начиная со 2-го) =====
    if (round >= 2 && currentUserHealth > 0 && userCutmanRegen > 0) {
      const heal = Math.round(baseHealth * (userCutmanRegen / 100));
      const maxUserHealth = baseHealth + Math.round(baseHealth * (userHealthBonus / 100));
      currentUserHealth = Math.min(maxUserHealth, currentUserHealth + heal);
      console.log(`  💊 User Cutman heals ${heal} HP (now ${currentUserHealth})`);
    }
    if (round >= 2 && currentRivalHealth > 0 && rivalCutmanRegen > 0) {
      const heal = Math.round(baseHealth * (rivalCutmanRegen / 100));
      const maxRivalHealth = baseHealth + Math.round(baseHealth * (rivalHealthBonus / 100));
      currentRivalHealth = Math.min(maxRivalHealth, currentRivalHealth + heal);
      console.log(`  💊 Rival Cutman heals ${heal} HP (now ${currentRivalHealth})`);
    }
    
    events.push({ 
      type: 'round-start', 
      round,
      userHealthAfter: currentUserHealth,  // ← HP после Cutman
      rivalHealthAfter: currentRivalHealth
    });
    
    if (availableClasses.length === 0) break;

    const randomIndex = Math.floor(Math.random() * availableClasses.length);
    const selectedClass = availableClasses[randomIndex];
    usedClasses.push(selectedClass);
    availableClasses = availableClasses.filter((_, i) => i !== randomIndex);

    const newUserFighters = userCards.filter(sel => sel.weightClass === selectedClass && !currentUserCards.some(c => c.fighter.Fighter === sel.fighter.Fighter));
    const newRivalFighters = rivalCards.filter(sel => sel.weightClass === selectedClass && !currentRivalCards.some(c => c.fighter.Fighter === sel.fighter.Fighter));

    const userSlots = 5 - currentUserCards.length;
    const userCardsToAdd = newUserFighters.slice(0, userSlots);
    const rivalSlots = 5 - currentRivalCards.length;
    const rivalCardsToAdd = newRivalFighters.slice(0, rivalSlots);

        if (userCardsToAdd.length > 0) {
      currentUserCards = [...currentUserCards, ...userCardsToAdd];
      userCardsToAdd.forEach(c => {
        const style = getCardStyle(c);
        userCardHistory.push({ style });
        console.log(`  🃏 User card: ${c.fighter.Fighter} (${style})`);
      });
      
    }
    if (rivalCardsToAdd.length > 0) {
      currentRivalCards = [...currentRivalCards, ...rivalCardsToAdd];
      rivalCardsToAdd.forEach(c => {
        const style = getCardStyle(c);
        rivalCardHistory.push({ style });
        console.log(`  🃏 Rival card: ${c.fighter.Fighter} (${style})`);
      });
      
    }

            // === 1. ПРОВЕРКА COMBO (сначала определяем комбо) ===

    // Если выпала новая карта — сбрасываем флаг
    if (userCardsToAdd.length > 0) userComboActivated = false;
    if (rivalCardsToAdd.length > 0) rivalComboActivated = false;

    let userCombo = null, rivalCombo = null;
    if (userComboAbilities.length > 0) {
      console.log('  🔍 Checking user COMBO...');
      userCombo = checkCombo(userComboAbilities, userCardHistory, userComboActivated);
      if (userCombo) userComboActivated = true;
    }
    if (rivalComboAbilities.length > 0) {
      console.log('  🔍 Checking rival COMBO...');
      rivalCombo = checkCombo(rivalComboAbilities, rivalCardHistory, rivalComboActivated);
      if (rivalCombo) rivalComboActivated = true;
    }

    // === 2. СЧИТАЕМ СУММУ КАРТ ===

    let userTotalDamage = currentUserCards.reduce((sum, card) => sum + Math.round(card.fighter['Total Damage']), 0);
    let rivalTotalDamage = currentRivalCards.reduce((sum, card) => sum + Math.round(card.fighter['Total Damage']), 0);

    // === 3. ПРИМЕНЯЕМ ADAPTATION (для отображения) ===

    let userAdaptationBonus = 0;
    let rivalAdaptationBonus = 0;
    let userDefenseBlockBonus = 0;
    let rivalDefenseBlockBonus = 0;

    if (round >= 2) {
      const roundsPlayed = round - 1;
      userAdaptationBonus = userAdaptationBoost * roundsPlayed;
      rivalAdaptationBonus = rivalAdaptationBoost * roundsPlayed;
      userDefenseBlockBonus = userDefenseBlock * roundsPlayed;
      rivalDefenseBlockBonus = rivalDefenseBlock * roundsPlayed;
    }

    const userTotalDamageForDisplay = Math.round(userTotalDamage * (1 + userAdaptationBonus / 100));
    const rivalTotalDamageForDisplay = Math.round(rivalTotalDamage * (1 + rivalAdaptationBonus / 100));

    // === 4. ФОРМИРУЕМ СТРОКИ ДЛЯ ОТОБРАЖЕНИЯ (с учётом комбо) ===

    let userDisplayDamage = String(userTotalDamageForDisplay);
    let rivalDisplayDamage = String(rivalTotalDamageForDisplay);
    if (userCombo && (userCombo.hitCount || 1) > 1) {
      userDisplayDamage = `${userCombo.hitCount} × ${Math.round(userTotalDamageForDisplay / userCombo.hitCount)}`;
    }
    if (rivalCombo && (rivalCombo.hitCount || 1) > 1) {
      rivalDisplayDamage = `${rivalCombo.hitCount} × ${Math.round(rivalTotalDamageForDisplay / rivalCombo.hitCount)}`;
    }

    // === 5. ОТПРАВЛЯЕМ card-appear (уже с правильными данными) ===

    events.push({
      type: 'card-appear', round, weightClass: selectedClass,
      userActiveCards: currentUserCards.map(c => ({ ...c, fighter: { ...c.fighter } })),
      rivalActiveCards: currentRivalCards.map(c => ({ ...c, fighter: { ...c.fighter } })),
      userDisplayDamage,
      rivalDisplayDamage,
      userRawDamage: userTotalDamageForDisplay,
      rivalRawDamage: rivalTotalDamageForDisplay
    });

    // === 6. ПРИМЕНЯЕМ COMBO К УРОНУ (для damage) ===

    let userDamageMultiplier = 1.0, rivalDamageMultiplier = 1.0;
    let userHitCount = 1, rivalHitCount = 1;
    let userBlockIncomingPercent = 0, rivalBlockIncomingPercent = 0;

    if (userCombo) {
      userDamageMultiplier = userCombo.damageMultiplier;
      userHitCount = userCombo.hitCount || 1;
      userBlockIncomingPercent = userCombo.blockIncomingPercent || 0;
      console.log(`🔥 User COMBO: ${userCombo.name} x${userDamageMultiplier}, hits: ${userHitCount}, block: ${userBlockIncomingPercent}%`);
    }

    if (rivalCombo) {
      rivalDamageMultiplier = rivalCombo.damageMultiplier;
      rivalHitCount = rivalCombo.hitCount || 1;
      rivalBlockIncomingPercent = rivalCombo.blockIncomingPercent || 0;
      console.log(`🔥 Rival COMBO: ${rivalCombo.name} x${rivalDamageMultiplier}, hits: ${rivalHitCount}, block: ${rivalBlockIncomingPercent}%`);
    }

        // === 7. БЛОК, АДАПТАЦИЯ И ФИНАЛЬНЫЙ УРОН (новая логика) ===
    //
    // Порядок расчёта:
    //   1. base = сумма карт раунда
    //   2. adaptation — бафф атакующего (striker, со 2-го раунда)
    //   3. combo multiplier × hit_count — множитель combo атакующего
    //   4. block — блок защитника (Defense у grappler со 2-го раунда + combo block_incoming)
    //   5. actual = potential × (1 - blockPct/100), cap blockPct на 100
    //
    // Урон per-hit рассчитывается на сервере и передаётся фронту готовым.

    // --- 7.1 Считаем потенциальный урон (без блоков защитника) ---
    const userAdaptMult = userAdaptationBonus > 0 ? (1 + userAdaptationBonus / 100) : 1;
    const rivalAdaptMult = rivalAdaptationBonus > 0 ? (1 + rivalAdaptationBonus / 100) : 1;

    // potentialUserDamage = урон, который ИГРОК нанёс бы СОПЕРНИКУ без блоков соперника
    const potentialUserDamage = Math.round(
      userTotalDamage * userAdaptMult * userDamageMultiplier * userHitCount
    );
    // potentialRivalDamage = урон, который СОПЕРНИК нанёс бы ИГРОКУ без блоков игрока
    const potentialRivalDamage = Math.round(
      rivalTotalDamage * rivalAdaptMult * rivalDamageMultiplier * rivalHitCount
    );

    // --- 7.2 Считаем суммарный блок защитника (cap 100%) ---
    // Блок соперника (защита от урона игрока) = Defense соперника + combo block_incoming соперника
    const totalRivalBlockPct = Math.min(100, (rivalDefenseBlockBonus || 0) + (rivalBlockIncomingPercent || 0));
    // Блок игрока (защита от урона соперника)
    const totalUserBlockPct = Math.min(100, (userDefenseBlockBonus || 0) + (userBlockIncomingPercent || 0));

    if (rivalDefenseBlockBonus > 0 || rivalBlockIncomingPercent > 0) {
      console.log(`  🛡️ Rival blocks ${totalRivalBlockPct}% (Defense: ${rivalDefenseBlockBonus}% + Combo: ${rivalBlockIncomingPercent}%)`);
    }
    if (userDefenseBlockBonus > 0 || userBlockIncomingPercent > 0) {
      console.log(`  🛡️ User blocks ${totalUserBlockPct}% (Defense: ${userDefenseBlockBonus}% + Combo: ${userBlockIncomingPercent}%)`);
    }

    // --- 7.3 Финальный урон (после блоков защитника) ---
    const finalUserDamage = Math.round(potentialUserDamage * (1 - totalRivalBlockPct / 100));
    const finalRivalDamage = Math.round(potentialRivalDamage * (1 - totalUserBlockPct / 100));

    // --- 7.4 Суммарный заблокированный урон ---
    const userBlockedDamage = potentialUserDamage - finalUserDamage;   // игрок нанёс бы, но соперник заблокировал
    const rivalBlockedDamage = potentialRivalDamage - finalRivalDamage; // соперник нанёс бы, но игрок заблокировал

    // --- 7.5 Флаг "полный блок" (block_incoming = 100% у соперника/игрока) ---
    // Если у защитника полный блок — атакующая сторона НЕ анимирует удары
    const userFullyBlocked = totalRivalBlockPct >= 100;  // удары игрока не показываем
    const rivalFullyBlocked = totalUserBlockPct >= 100;  // удары соперника не показываем

    // --- 7.6 Разбивка на per-hit (с корректировкой округления на последнем ударе) ---
    const distributeEvenly = (total, hits) => {
      if (hits <= 0) return [];
      if (total === 0) return new Array(hits).fill(0);
      const per = Math.round(total / hits);
      const arr = new Array(hits - 1).fill(per);
      const last = total - per * (hits - 1);  // остаток на последний удар (может быть отрицательным, но сумма точная)
      arr.push(last);
      return arr;
    };

    const userDamagePerHit = userHitCount > 0 ? Math.round(finalUserDamage / userHitCount) : 0;
    const rivalDamagePerHit = rivalHitCount > 0 ? Math.round(finalRivalDamage / rivalHitCount) : 0;

    const userBlockedPerHit = distributeEvenly(userBlockedDamage, userHitCount);
    const rivalBlockedPerHit = distributeEvenly(rivalBlockedDamage, rivalHitCount);

    if (userCombo) {
      console.log(`🔥 User COMBO: ${userCombo.name} | potential: ${potentialUserDamage} | block: ${totalRivalBlockPct}% | actual: ${finalUserDamage} | blocked: ${userBlockedDamage} | per hit: [${userBlockedPerHit}]`);
    }
    if (rivalCombo) {
      console.log(`🔥 Rival COMBO: ${rivalCombo.name} | potential: ${potentialRivalDamage} | block: ${totalUserBlockPct}% | actual: ${finalRivalDamage} | blocked: ${rivalBlockedDamage} | per hit: [${rivalBlockedPerHit}]`);
    }

    // --- 7.7 Применяем урон к HP ---
    currentRivalHealth = Math.max(0, currentRivalHealth - finalUserDamage);
    currentUserHealth = Math.max(0, currentUserHealth - finalRivalDamage);

    // === 9. HEDGEHOG ===

    if (userCombo?.reflectIncomingPercent > 0 && finalRivalDamage > 0) {
      const reflected = Math.round(finalRivalDamage * (userCombo.reflectIncomingPercent / 100));
      currentRivalHealth = Math.max(0, currentRivalHealth - reflected);
      console.log(`  🦔 User Hedgehog reflects ${reflected} damage`);
    }
    if (rivalCombo?.reflectIncomingPercent > 0 && finalUserDamage > 0) {
      const reflected = Math.round(finalUserDamage * (rivalCombo.reflectIncomingPercent / 100));
      currentUserHealth = Math.max(0, currentUserHealth - reflected);
      console.log(`  🦔 Rival Hedgehog reflects ${reflected} damage`);
    }

    // === 10. ЛОГИ ===

    console.log(`📊 === ROUND ${round} SUMMARY ===`);
    console.log(`  👤 User cards (${currentUserCards.length}):`);
    currentUserCards.forEach(c => {
      const style = getCardStyle(c);
      console.log(`    - ${c.fighter.Fighter} (${style}) | Damage: ${c.fighter['Total Damage']}`);
    });
    console.log(`  🤖 Rival cards (${currentRivalCards.length}):`);
    currentRivalCards.forEach(c => {
      const style = getCardStyle(c);
      console.log(`    - ${c.fighter.Fighter} (${style}) | Damage: ${c.fighter['Total Damage']}`);
    });
    console.log(`  ⚡ User base damage: ${userTotalDamage}, Rival base damage: ${rivalTotalDamage}`);

    if (userCombo) {
      console.log(`  🔥 User COMBO: ${userCombo.name} | Multiplier: ${userDamageMultiplier} | Hits: ${userHitCount}`);
    }
    if (rivalCombo) {
      console.log(`  🔥 Rival COMBO: ${rivalCombo.name} | Multiplier: ${rivalDamageMultiplier} | Hits: ${rivalHitCount}`);
    }
    if (userBlockIncomingPercent > 0) console.log(`  🛡️ User BLOCKS ${userBlockIncomingPercent}% rival damage`);
    if (rivalBlockIncomingPercent > 0) console.log(`  🛡️ Rival BLOCKS ${rivalBlockIncomingPercent}% user damage`);

    console.log(`  💥 Final damage: User ${finalUserDamage} -> Rival, Rival ${finalRivalDamage} -> User`);
    console.log(`  ❤️ Health after: User ${currentUserHealth}/${baseHealth + Math.round(baseHealth * (userHealthBonus / 100))}, Rival ${currentRivalHealth}/${baseHealth + Math.round(baseHealth * (rivalHealthBonus / 100))}`);

        // === 11. ОТПРАВЛЯЕМ damage ===

    console.log(`📊 [SERVER] R${round} | userHitCount=${userHitCount} rivalHitCount=${rivalHitCount} | userDmg=${finalUserDamage} rivalDmg=${finalRivalDamage} | rivalCombo=${rivalCombo ? rivalCombo.name : 'none'} | userCombo=${userCombo ? userCombo.name : 'none'} | rivalBlockedPerHit=[${rivalBlockedPerHit}] userBlockedPerHit=[${userBlockedPerHit}]`);

    events.push({
      type: 'damage', round,
      userDamage: finalUserDamage, rivalDamage: finalRivalDamage,
      userBlockedDamage, rivalBlockedDamage,
      // === НОВЫЕ ПОЛЯ: per-hit данные (готово с сервера) ===
      userDamagePerHit, rivalDamagePerHit,
      userBlockedPerHit, rivalBlockedPerHit,
      userFullyBlocked, rivalFullyBlocked,
      userHealthAfter: currentUserHealth, rivalHealthAfter: currentRivalHealth,
      userHealthMax: baseHealth + Math.round(baseHealth * (userHealthBonus / 100)),
      rivalHealthMax: baseHealth + Math.round(baseHealth * (rivalHealthBonus / 100)),
      userHitCount, rivalHitCount,
      userCombo: userCombo ? { name: userCombo.name, multiplier: userDamageMultiplier } : null,
      rivalCombo: rivalCombo ? { name: rivalCombo.name, multiplier: rivalDamageMultiplier } : null
    });

    // === 12. ПРОВЕРКА НА KO ===

    if (currentRivalHealth <= 0 && currentUserHealth > 0) {
      events.push({ type: 'battle-end', result: { isOpen: true, result: 'win', resultType: 'ko' } });
      return { events, winningRound: round };
    }
    if (currentUserHealth <= 0 && currentRivalHealth > 0) {
      events.push({ type: 'battle-end', result: { isOpen: true, result: 'loss', resultType: 'ko' } });
      return { events, winningRound: round };
    }
    if (currentUserHealth <= 0 && currentRivalHealth <= 0) {
      events.push({ type: 'battle-end', result: { isOpen: true, result: 'draw' } });
      return { events, winningRound: round };
    }

    if (round < 5) events.push({ type: 'round-end', round });
  }

  const healthDiff = Math.abs(currentUserHealth - currentRivalHealth);
  let result;
  if (currentUserHealth > currentRivalHealth) result = { isOpen: true, result: 'win', resultType: healthDiff >= 100 ? 'decision-unanimous' : 'decision-split' };
  else if (currentRivalHealth > currentUserHealth) result = { isOpen: true, result: 'loss', resultType: healthDiff >= 100 ? 'decision-unanimous' : 'decision-split' };
  else result = { isOpen: true, result: 'draw' };
  events.push({ type: 'battle-end', result });
  return { events, winningRound: 5 };
}

// ---------- PVP ----------
app.post('/api/pvp/start', authenticate, async (req, res) => {
  try {
    const { tournamentId, betAmount: requestBetAmount, tier_name } = req.body;
    const userId = req.user.userId;
    let betAmount = requestBetAmount;

    console.log(`🎮 PvP start: userId=${userId}, tournamentId=${tournamentId}, betAmount=${betAmount}, tier_name=${tier_name}`);

    const { data: userBet, error: betError } = await supabase
      .from('bets').select('total_damage, selections')
      .eq('user_id', userId).eq('tournament_id', tournamentId).eq('cancelled', false).single();
    if (betError) {
      console.error('❌ User bet error:', betError);
      return res.status(400).json({ error: 'No valid bet found for this tournament' });
    }

        const { data: user, error: userError } = await supabase
      .from('users').select('coins, tickets, level').eq('id', userId).single();
    if (userError) throw userError;

    // Загружаем конфигурацию лиги (если указана)
    let tierConfig = null;
    if (tier_name) {
      console.log(`🔍 [Tier] tier_name received: "${tier_name}"`);
      const { data: config } = await supabase
        .from('ranking_tiers_config')
        .select('*')
        .eq('tier_name', tier_name)
        .single();
      
      if (!config) {
        return res.status(400).json({ error: 'Invalid ranking tier' });
      }
      tierConfig = config;
      
      // Проверяем уровень игрока
      if (user.level < config.min_player_level) {
        return res.status(400).json({ error: `Player level too low. Required: ${config.min_player_level}` });
      }
      
      // Проверяем, что лига открыта
console.log(`🔍 [Tier] Checking league progress for userId=${userId}, tournamentId=${tournamentId}, tier_name="${tier_name}"`);

const isContenders = tier_name === 'ufc_contenders' || tier_name.endsWith('_contenders');

if (isContenders) {
  // Contenders всегда открыта, создаём запись если нужно
  const { data: existingProgress } = await supabase
    .from('user_league_progress')
    .select('tier_levels_remaining')
    .eq('user_id', userId)
    .eq('tournament_id', tournamentId)
    .eq('tier_name', tier_name)
    .single();
  
  if (!existingProgress) {
    console.log(`📊 [Tier] Creating Contenders progress record`);
    await supabase.from('user_league_progress').insert({
      user_id: userId,
      tournament_id: tournamentId,
      tier_name: tier_name,
      tier_levels_remaining: tierConfig.tier_levels,
      ranking_points: 0
    });
  }
  
  console.log(`✅ [Tier] ${tier_name} is always open`);
  // Contenders открыта, просто продолжаем выполнение
  
} else {
  // Для Pro, Elite, Legend — проверяем ПРЕДЫДУЩУЮ лигу
  const tierOrder = ['ufc_contenders', 'ufc_pro', 'ufc_elite', 'ufc_legend'];
  const currentIdx = tierOrder.indexOf(tier_name);
  
  if (currentIdx > 0) {
    const prevTierName = tierOrder[currentIdx - 1];
    console.log(`🔍 [Tier] Checking previous tier: ${prevTierName}`);
    
    const { data: prevProgress } = await supabase
      .from('user_league_progress')
      .select('tier_levels_remaining')
      .eq('user_id', userId)
      .eq('tournament_id', tournamentId)
      .eq('tier_name', prevTierName)
      .single();
    
    if (!prevProgress || prevProgress.tier_levels_remaining > 0) {
      console.log(`❌ [Tier] ${tier_name} not unlocked - previous tier ${prevTierName} has ${prevProgress?.tier_levels_remaining} wins remaining`);
      return res.status(400).json({ error: 'This tier is not unlocked yet' });
    }
    console.log(`✅ [Tier] ${tier_name} unlocked - previous tier ${prevTierName} completed`);
  }
}
      
      // Для Contenders — ставка фиксированная
      if (tier_name === 'ufc_contenders' || tier_name.endsWith('_contenders')) {
        betAmount = tierConfig.entry_fee_min;
      }
      
      // Проверяем, что ставка в диапазоне
      if (betAmount < tierConfig.entry_fee_min || betAmount > tierConfig.entry_fee_max) {
        return res.status(400).json({ error: `Bet must be between ${tierConfig.entry_fee_min} and ${tierConfig.entry_fee_max}` });
      }
      
      // Проверяем билеты
      if (user.tickets < tierConfig.tickets_fee) {
        return res.status(400).json({ error: `Not enough tickets. Required: ${tierConfig.tickets_fee}` });
      }
    }

    if (user.coins < betAmount) return res.status(400).json({ error: 'Not enough coins' });

    const ticketsToSpend = tierConfig ? tierConfig.tickets_fee : 1;
    await supabase.from('users')
      .update({ coins: user.coins - betAmount, tickets: user.tickets - ticketsToSpend })
      .eq('id', userId);

    const { data: userAbilitiesData } = await supabase
      .from('user_abilities').select(`ability_id, current_level, abilities!inner (id, name, style, type, max_level, combo_required_style, combo_required_count)`)
      .eq('user_id', userId).gt('current_level', 0);
    
    let userAbilities = [];
    if (userAbilitiesData && userAbilitiesData.length > 0) {
      const abilityIds = userAbilitiesData.map(ua => ua.ability_id);
      const { data: levels } = await supabase.from('ability_levels').select('*').in('ability_id', abilityIds);
      userAbilities = userAbilitiesData.map(ua => ({
        ...ua.abilities, current_level: ua.current_level,
        level_data: levels?.find(l => l.ability_id === ua.ability_id && l.level === ua.current_level) || null
      }));
    }
    
    console.log(`🎯 User abilities: ${userAbilities.length}`);
    console.log('🔍 USER ABILITIES DETAIL:');
    userAbilities.forEach(ua => console.log(`  - ${ua.name} (${ua.type}) level ${ua.current_level}/${ua.max_level}:`, ua.level_data));

    const { data: tournamentFighters } = await supabase
      .from('fighters').select('weight_class').eq('tournament_id', tournamentId);
    const allWeightClasses = [...new Set(tournamentFighters.map(f => f.weight_class))];
    console.log(`📊 Weight classes:`, allWeightClasses);

        const { data: rivals } = await supabase
      .from('bets').select('user_id, total_damage, selections')
      .eq('tournament_id', tournamentId).eq('cancelled', false).neq('user_id', userId);

    if (!rivals || rivals.length === 0) {
      await supabase.from('users')
        .update({ coins: user.coins, tickets: user.tickets })
        .eq('id', userId);
      return res.status(400).json({ error: 'No opponents available' });
    }

    // Если указана лига — фильтруем соперников
    let filteredRivals = rivals;
    if (tier_name) {
      const isContenders = tier_name === 'ufc_contenders' || tier_name.endsWith('_contenders');
      
      if (isContenders) {
        // ДЛЯ CONTENDERS: выбираем ВСЕХ игроков с активными ставками в этой лиге
        console.log(`🔍 [Tier] Looking for Contenders opponents...`);
        
        const { data: contendersPlayers } = await supabase
          .from('user_league_progress')
          .select('user_id')
          .eq('tournament_id', tournamentId)
          .eq('tier_name', tier_name)
          .neq('user_id', userId);
        
        const contenderIds = contendersPlayers?.map(r => r.user_id) || [];
        console.log(`🔍 [Tier] Found ${contenderIds.length} players in Contenders:`, contenderIds);
        
        filteredRivals = rivals.filter(r => contenderIds.includes(r.user_id));
        
            } else {
        // ДЛЯ PRO/ELITE/LEGEND: ищем тех, у кого разблокирована ТЕКУЩАЯ лига,
        // то есть ПРЕДЫДУЩАЯ лига пройдена (tier_levels_remaining = 0)
        const tierOrder = ['ufc_contenders', 'ufc_pro', 'ufc_elite', 'ufc_legend'];
        const currentIdx = tierOrder.indexOf(tier_name);
        const prevTierName = tierOrder[currentIdx - 1];
        
        console.log(`🔍 [Tier] Looking for ${tier_name} opponents...`);
        console.log(`🔍 [Tier] Required: ${prevTierName} must have tier_levels_remaining = 0`);
        
        const { data: eligibleRivals } = await supabase
          .from('user_league_progress')
          .select('user_id')
          .eq('tournament_id', tournamentId)
          .eq('tier_name', prevTierName)         // ← ПРЕДЫДУЩАЯ лига!
          .eq('tier_levels_remaining', 0)        // ← пройдена
          .neq('user_id', userId);
        
        const eligibleIds = eligibleRivals?.map(r => r.user_id) || [];
        console.log(`🔍 [Tier] Found ${eligibleIds.length} players with ${tier_name} unlocked:`, eligibleIds);
        
        filteredRivals = rivals.filter(r => eligibleIds.includes(r.user_id));
      }
      
      if (filteredRivals.length === 0) {
        console.log(`❌ [Tier] No opponents found after filtering`);
        await supabase.from('users')
          .update({ coins: user.coins, tickets: user.tickets })
          .eq('id', userId);
        return res.status(400).json({ error: 'No opponents available in this tier' });
      }
      console.log(`✅ [Tier] Found ${filteredRivals.length} opponents after filtering`);
    }

    const userDamage = userBet.total_damage;
    let bestRival = filteredRivals[0];
    let minDiff = Math.abs(userDamage - bestRival.total_damage);
    for (const r of filteredRivals) {
      const diff = Math.abs(userDamage - r.total_damage);
      if (diff < minDiff) { minDiff = diff; bestRival = r; }
    }

    const { data: rivalProfile } = await supabase
  .from('users').select('username, photo_url, style').eq('id', bestRival.user_id).single();

    const { data: rivalAbilitiesData } = await supabase
      .from('user_abilities').select(`ability_id, current_level, abilities!inner (id, name, style, type, max_level, combo_required_style, combo_required_count)`)
      .eq('user_id', bestRival.user_id).gt('current_level', 0);
    
    let rivalAbilities = [];
    if (rivalAbilitiesData && rivalAbilitiesData.length > 0) {
      const abilityIds = rivalAbilitiesData.map(ua => ua.ability_id);
      const { data: levels } = await supabase.from('ability_levels').select('*').in('ability_id', abilityIds);
      rivalAbilities = rivalAbilitiesData.map(ua => ({
        ...ua.abilities, current_level: ua.current_level,
        level_data: levels?.find(l => l.ability_id === ua.ability_id && l.level === ua.current_level) || null
      }));
    }
    
    console.log(`🎯 Rival abilities: ${rivalAbilities.length}`);
    console.log('🔍 RIVAL ABILITIES DETAIL:');
    rivalAbilities.forEach(ua => console.log(`  - ${ua.name} (${ua.type}) level ${ua.current_level}/${ua.max_level}:`, ua.level_data));

    const userCards = userBet.selections;
    const rivalCards = bestRival.selections;
    
    const allFighterNames = [...userCards.map(c => c.fighter.Fighter), ...rivalCards.map(c => c.fighter.Fighter)];
    const { data: fightersData } = await supabase
      .from('fighters').select('*').in('fighter_name', allFighterNames).eq('tournament_id', tournamentId);
    
    console.log(`📊 Loaded ${fightersData?.length || 0} fighters data for damage calculation`);
    console.log('📊 USER CARDS BEFORE BONUSES:');
    userCards.forEach(c => console.log(`  ${c.fighter.Fighter}: damage=${c.fighter['Total Damage']}, Str=${c.fighter.Str}, Td=${c.fighter.Td}, Sub=${c.fighter.Sub}`));
    console.log('📊 RIVAL CARDS BEFORE BONUSES:');
    rivalCards.forEach(c => console.log(`  ${c.fighter.Fighter}: damage=${c.fighter['Total Damage']}, Str=${c.fighter.Str}, Td=${c.fighter.Td}, Sub=${c.fighter.Sub}`));
    
    const { cards: enhancedUserCards, healthBonus: userHealthBonus } = applyPassiveAbilities(userCards, userAbilities, fightersData);
    const { cards: enhancedRivalCards, healthBonus: rivalHealthBonus } = applyPassiveAbilities(rivalCards, rivalAbilities, fightersData);

    console.log(`💪 User health bonus: +${userHealthBonus}%`);
    console.log(`💪 Rival health bonus: +${rivalHealthBonus}%`);
    console.log('📊 USER CARDS AFTER BONUSES:');
    enhancedUserCards.forEach(c => console.log(`  ${c.fighter.Fighter}: damage=${c.fighter['Total Damage']}`));
    console.log('📊 RIVAL CARDS AFTER BONUSES:');
    enhancedRivalCards.forEach(c => console.log(`  ${c.fighter.Fighter}: damage=${c.fighter['Total Damage']}`));

    const userComboAbilities = userAbilities.filter(a => a.type === 'combo');
    const rivalComboAbilities = rivalAbilities.filter(a => a.type === 'combo');
    
    console.log(`🎯 User COMBO abilities: ${userComboAbilities.length}`);
    console.log(`🎯 Rival COMBO abilities: ${rivalComboAbilities.length}`);

    const { events: battleEvents, winningRound } = calculateBattleScript(
      enhancedUserCards, enhancedRivalCards, allWeightClasses,
      userHealthBonus, rivalHealthBonus,
      userComboAbilities, rivalComboAbilities,
      userAbilities, rivalAbilities  // ← НОВЫЕ ПАРАМЕТРЫ
    );

    const lastEvent = battleEvents[battleEvents.length - 1];
    const { result, resultType } = lastEvent.result;

    let baseCoeff = 0;
    if (result === 'win') {
      if (resultType === 'ko') baseCoeff = 2.0;
      else if (resultType === 'decision-unanimous') baseCoeff = 1.5;
      else if (resultType === 'decision-split') baseCoeff = 1.2;
    } else if (result === 'draw') baseCoeff = 1.0;

    let winCoefficient = baseCoeff;
    if (result === 'win' && resultType === 'ko' && winningRound < 5) winCoefficient = baseCoeff + (5 - winningRound) * 0.1;

    console.log(`🏆 Result: ${result} ${resultType || ''}, round: ${winningRound}, coeff: ${winCoefficient}`);

    let coinsReward = 0, expReward = 0;
    if (result === 'win') {
      coinsReward = Math.ceil(betAmount * winCoefficient);
      expReward = resultType === 'ko' ? 10 : (resultType === 'decision-unanimous' ? 7 : 5);
    } else if (result === 'loss') {
      expReward = resultType === 'ko' ? 1 : (resultType === 'decision-unanimous' ? 2 : 3);
    } else if (result === 'draw') {
  let drawReward = betAmount;
  if (tierConfig) {
    const rakeAmount = Math.ceil(betAmount * tierConfig.rake_percent);
    drawReward = betAmount - rakeAmount;
  }
  coinsReward = drawReward;
  expReward = 4;
}

       let bonusTickets = 0; 
      let rankingPointsReward = 0;
       // Применяем модификаторы лиги к наградам
    
      if (tierConfig) {
      expReward = Math.round(expReward * tierConfig.exp_multiplier);
      
      // Монеты с комиссией
      if (!tierConfig.coin_reward) {
        coinsReward = 0;
      } else if (result === 'win' && coinsReward > 0) {
        const rake = Math.round(coinsReward * tierConfig.rake_percent);
        coinsReward = coinsReward - rake;
      }
      
      // Бонусные билеты
      bonusTickets = 0;
      if (tierConfig.ticket_rewards && result === 'win') {
        const tr = tierConfig.ticket_rewards;
        if (resultType === 'ko') bonusTickets = tr.ko || 0;
        else if (resultType === 'decision-unanimous') bonusTickets = tr.udec || 0;
        else if (resultType === 'decision-split') bonusTickets = tr.sdec || 0;
      }
      
      // Ranking Points
      rankingPointsReward = 0;
      if (tierConfig.ranking_points_rewards) {
        const rp = tierConfig.ranking_points_rewards;
        if (result === 'win') {
          if (resultType === 'ko') rankingPointsReward = rp.ko || 5;
          else if (resultType === 'decision-unanimous') rankingPointsReward = rp.udec || 3;
          else if (resultType === 'decision-split') rankingPointsReward = rp.sdec || 2;
        } else if (result === 'draw') {
          rankingPointsReward = rp.draw || 1;
        }
      }
      
      // Обновляем Ranking Points
      if (rankingPointsReward > 0) {
        await supabase.rpc('update_ranking_points', {
          p_user_id: userId,
          p_tournament_id: tournamentId,
          p_tier_name: tier_name,
          p_points: rankingPointsReward
        });
      }
      
       // Обновляем tier_levels_remaining при победе (в ТОЙ ЖЕ лиге)
if (result === 'win') {
  let { data: currentProgress } = await supabase
    .from('user_league_progress')
    .select('tier_levels_remaining')
    .eq('user_id', userId)
    .eq('tournament_id', tournamentId)
    .eq('tier_name', tier_name)
    .single();
  
  if (!currentProgress) {
    const initialLevels = tierConfig?.tier_levels || 3;
    await supabase.from('user_league_progress').insert({
      user_id: userId,
      tournament_id: tournamentId,
      tier_name: tier_name,
      tier_levels_remaining: initialLevels,
      ranking_points: 0
    });
    currentProgress = { tier_levels_remaining: initialLevels };
  }
  
  if (currentProgress.tier_levels_remaining > 0) {

    console.log(`📊 [Tier] Will update ${tier_name}: current=${currentProgress.tier_levels_remaining}`);

    const newRemaining = currentProgress.tier_levels_remaining - 1;
    
    await supabase.from('user_league_progress')
      .update({ 
        tier_levels_remaining: newRemaining,
        updated_at: new Date()
      })
      .eq('user_id', userId)
      .eq('tournament_id', tournamentId)
      .eq('tier_name', tier_name);

console.log(`✅ [Tier] Updated ${tier_name}: ${currentProgress.tier_levels_remaining} -> ${newRemaining}`);

  }
}
      
      
    }

    // ===== FIGHT PASS: Получаем множители опыта =====
    const winnerExpMultiplier = await getUserExpMultiplier(userId);
    const loserExpMultiplier = await getUserExpMultiplier(bestRival.user_id);

    // Начисляем опыт и монеты
    const winnerId = result === 'win' ? userId : (result === 'loss' ? bestRival.user_id : null);
    let updatedWinner = null;

    // Победитель получает монеты + опыт (с умножением)
    if (winnerId) {
      const actualWinnerExpReward = Math.round(expReward * winnerExpMultiplier);
      
      const { data: winner } = await supabase
        .from('users').select('coins, tickets, experience, level, exp_points').eq('id', winnerId).single();
      const newExp = winner.experience + actualWinnerExpReward;
      const newCoins = winner.coins + coinsReward;
      const newTickets = winner.tickets + (bonusTickets || 0);
      const { level, currentExp, nextLevelExp } = calculateLevel(newExp);
      let newExpPoints = winner.exp_points;
      if (level > winner.level) newExpPoints += (level - winner.level);
      
            await supabase.from('users')
        .update({ coins: newCoins, tickets: newTickets, experience: newExp, level: level, exp_points: newExpPoints })
        .eq('id', winnerId);
      
      updatedWinner = { userId: winnerId, coins: newCoins, totalExp: newExp, level, currentExp, nextLevelExp, expPoints: newExpPoints };
    }

    // Проигравший получает ТОЛЬКО опыт (с умножением)
    const loserId = result === 'win' ? bestRival.user_id : (result === 'loss' ? userId : null);
    if (loserId) {
      const actualLoserExpReward = Math.round(expReward * loserExpMultiplier);
      
      const { data: loser } = await supabase
        .from('users').select('experience, level, exp_points').eq('id', loserId).single();
      const loserNewExp = loser.experience + actualLoserExpReward;
      const { level: loserLevel } = calculateLevel(loserNewExp);
      let loserNewExpPoints = loser.exp_points;
      if (loserLevel > loser.level) loserNewExpPoints += (loserLevel - loser.level);
      
      await supabase.from('users')
        .update({ experience: loserNewExp, level: loserLevel, exp_points: loserNewExpPoints })
        .eq('id', loserId);
    }

    // При ничьей — оба получают опыт и возврат ставки (с умножением)
    if (result === 'draw') {
      const actualUserExpReward = Math.round(expReward * winnerExpMultiplier);
      const actualRivalExpReward = Math.round(expReward * loserExpMultiplier);
      
      const { data: currentUser } = await supabase
        .from('users').select('coins, experience, level, exp_points').eq('id', userId).single();
      const userNewExp = currentUser.experience + actualUserExpReward;
      const userNewCoins = currentUser.coins + coinsReward;
      const { level: userLevel } = calculateLevel(userNewExp);
      let userNewExpPoints = currentUser.exp_points;
      if (userLevel > currentUser.level) userNewExpPoints += (userLevel - currentUser.level);
      
      await supabase.from('users')
        .update({ coins: userNewCoins, experience: userNewExp, level: userLevel, exp_points: userNewExpPoints })
        .eq('id', userId);
      
      const { data: rivalUser } = await supabase
        .from('users').select('coins, experience, level, exp_points').eq('id', bestRival.user_id).single();
      const rivalNewExp = rivalUser.experience + actualRivalExpReward;
      const rivalNewCoins = rivalUser.coins + coinsReward;
      const { level: rivalLevel } = calculateLevel(rivalNewExp);
      let rivalNewExpPoints = rivalUser.exp_points;
      if (rivalLevel > rivalUser.level) rivalNewExpPoints += (rivalLevel - rivalUser.level);
      
      await supabase.from('users')
        .update({ coins: rivalNewCoins, experience: rivalNewExp, level: rivalLevel, exp_points: rivalNewExpPoints })
        .eq('id', bestRival.user_id);
    }

    await supabase.from('pvp_battles').insert({
      user_id: userId, rival_id: bestRival.user_id, tournament_id: tournamentId,
      bet_amount: betAmount, result: result, winner_id: winnerId,
      user_total_damage: enhancedUserCards.reduce((s, c) => s + c.fighter['Total Damage'], 0),
      rival_total_damage: enhancedRivalCards.reduce((s, c) => s + c.fighter['Total Damage'], 0)
    });

        const { data: updatedUser } = await supabase.from('users').select('coins, tickets').eq('id', userId).single();

    // Получаем обновлённый прогресс лиг
    const { data: updatedTierProgress } = await supabase
      .from('user_league_progress')
      .select('*')
      .eq('user_id', userId)
      .eq('tournament_id', tournamentId);

    res.json({
      success: true,
      battleScript: { events: battleEvents },
      rewards: { 
        coins: coinsReward, 
        experience: expReward, 
        tickets: bonusTickets,
        rankingPoints: rankingPointsReward 
      },
      rival: { username: rivalProfile?.username || 'Opponent', photoUrl: rivalProfile?.photo_url, style: rivalProfile?.style || null, selections: rivalCards },
      healthBonuses: { user: userHealthBonus, rival: rivalHealthBonus },
      updatedBalance: { coins: updatedUser.coins, tickets: updatedUser.tickets },
      updatedWinner: updatedWinner,
      tierProgress: updatedTierProgress,
      betAmountWithRake: tierConfig ? betAmount - Math.ceil(betAmount * tierConfig.rake_percent) : betAmount
    });
  } catch (err) {
    console.error('❌ PvP error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- СПОСОБНОСТИ ----------
app.get('/api/abilities/:style', authenticate, async (req, res) => {
  try {
    const { style } = req.params;
    const userId = req.user.userId;
    if (!['striker', 'grappler'].includes(style)) return res.status(400).json({ error: 'Invalid style' });
    
    const { data: abilities } = await supabase.from('abilities').select('*').eq('style', style).order('row_position').order('col_position');
    const abilityIds = abilities.map(a => a.id);
    const { data: levels } = await supabase.from('ability_levels').select('*').in('ability_id', abilityIds).order('level');
    
    const levelsByAbility = levels.reduce((acc, level) => {
      if (!acc[level.ability_id]) acc[level.ability_id] = [];
      acc[level.ability_id].push(level);
      return acc;
    }, {});
    
    const abilitiesWithLevels = abilities.map(ability => ({ ...ability, levels: levelsByAbility[ability.id] || [] }));
    const { data: userAbilities } = await supabase.from('user_abilities').select('ability_id, current_level').eq('user_id', userId);
    
    res.json({ abilities: abilitiesWithLevels, userAbilities: userAbilities || [] });
  } catch (err) {
    console.error('Error loading abilities:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/abilities/learn', authenticate, async (req, res) => {
  try {
    const { ability_id, level } = req.body;
    const userId = req.user.userId;
    
    const { data: ability } = await supabase.from('abilities').select('*').eq('id', ability_id).single();
    if (!ability) return res.status(404).json({ error: 'Ability not found' });
    
    const { data: levelData } = await supabase.from('ability_levels').select('*').eq('ability_id', ability_id).eq('level', level).single();
    if (!levelData) return res.status(404).json({ error: 'Level not found' });
    
    // ===== ЧИТАЕМ exp_points_spent ТОЖЕ =====
    const { data: user } = await supabase.from('users')
      .select('level, exp_points, exp_points_spent')
      .eq('id', userId)
      .single();
    
    if (user.level < ability.min_level) return res.status(400).json({ error: 'Player level too low' });
    
    if (ability.parent_ability_id) {
      const { data: parent } = await supabase.from('user_abilities').select('current_level').eq('user_id', userId).eq('ability_id', ability.parent_ability_id).single();
      if (!parent || parent.current_level === 0) return res.status(400).json({ error: 'Parent ability not learned' });
    }
    
    if (user.exp_points < levelData.cost) return res.status(400).json({ error: 'Not enough EXP points' });
    
    // ===== СПИСЫВАЕМ exp_points, УВЕЛИЧИВАЕМ exp_points_spent =====
    const newExpPoints = user.exp_points - levelData.cost;
    const newExpPointsSpent = (user.exp_points_spent || 0) + levelData.cost;
    
    await supabase.from('users')
      .update({ 
        exp_points: newExpPoints, 
        exp_points_spent: newExpPointsSpent,
        updated_at: new Date()
      })
      .eq('id', userId);
    
    const { data: existing } = await supabase.from('user_abilities').select('id').eq('user_id', userId).eq('ability_id', ability_id).single();
    if (existing) {
      await supabase.from('user_abilities').update({ current_level: level, updated_at: new Date() }).eq('id', existing.id);
    } else {
      await supabase.from('user_abilities').insert([{ user_id: userId, ability_id: ability_id, current_level: level }]);
    }
    
    // ===== ВОЗВРАЩАЕМ ОБА ЗНАЧЕНИЯ =====
    res.json({ 
      success: true, 
      new_exp_points: newExpPoints,
      new_exp_points_spent: newExpPointsSpent
    });
  } catch (err) {
    console.error('Error learning ability:', err);
    res.status(500).json({ error: err.message });
  }
});


// ---------- РАСЧЁТ PVP УРОНА ДЛЯ АКТИВНЫХ ТУРНИРОВ ----------
app.post('/api/user/pvp-damage', authenticate, async (req, res) => {
  try {
    const { tournamentIds, selections } = req.body;
    const userId = req.user.userId;
    
    if (!tournamentIds || !selections) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    
    const { data: userAbilitiesData } = await supabase
      .from('user_abilities')
      .select(`ability_id, current_level, abilities!inner (id, name, style, type, max_level, combo_required_style, combo_required_count)`)
      .eq('user_id', userId)
      .gt('current_level', 0);
    
    let userAbilities = [];
    if (userAbilitiesData && userAbilitiesData.length > 0) {
      const abilityIds = userAbilitiesData.map(ua => ua.ability_id);
      const { data: levels } = await supabase
        .from('ability_levels')
        .select('*')
        .in('ability_id', abilityIds);
      
      userAbilities = userAbilitiesData.map(ua => ({
        ...ua.abilities,
        current_level: ua.current_level,
        level_data: levels?.find(l => l.ability_id === ua.ability_id && l.level === ua.current_level) || null
      }));
    }
    
    const result = {};
    
    for (const tournamentId of tournamentIds) {
      const selectionsArray = selections[tournamentId];
      if (!selectionsArray || selectionsArray.length === 0) continue;
      
      const fighterNames = selectionsArray.map(s => s.fighter.Fighter);
      const { data: fightersData } = await supabase
        .from('fighters')
        .select('*')
        .eq('tournament_id', parseInt(tournamentId))
        .in('fighter_name', fighterNames);
      
      const { cards: enhancedCards } = applyPassiveAbilities(
        selectionsArray.map(sel => ({ ...sel, fighter: { ...sel.fighter } })),
        userAbilities,
        fightersData
      );
      
      const totalPvpDamage = enhancedCards.reduce((sum, card) => sum + (card.fighter['Total Damage'] || 0), 0);
      const perFighterPvpDamage = enhancedCards.map(card => card.fighter['Total Damage'] || 0);
      
      result[tournamentId] = {
        total: totalPvpDamage,
        perFighter: perFighterPvpDamage
      };
    }
    
    res.json(result);
  } catch (err) {
    console.error('❌ Error calculating PvP damage:', err);
    res.status(500).json({ error: err.message });
  }
});


// ---------- РЕЙТИНГОВЫЕ ЛИГИ ----------

// Получение конфигурации всех лиг
app.get('/api/ranking-tiers/config', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('ranking_tiers_config')
      .select('*')
      .order('sort_order');
    
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Получение прогресса пользователя по лигам для конкретного турнира
app.get('/api/ranking-tiers/progress', authenticate, async (req, res) => {
  try {
    const { tournament_id, league } = req.query;
    const userId = req.user.userId;
    
    if (!tournament_id) {
      return res.status(400).json({ error: 'tournament_id is required' });
    }
    
    let configQuery = supabase.from('ranking_tiers_config').select('*').order('sort_order');
    if (league) {
      configQuery = configQuery.eq('league', league);
    }
    
    const { data: configs } = await configQuery;
    
    if (!configs || configs.length === 0) {
      return res.json({ configs: [], progress: [] });
    }
    
    const { data: progress } = await supabase
      .from('user_league_progress')
      .select('*')
      .eq('user_id', userId)
      .eq('tournament_id', tournament_id);
    
    if (!progress || progress.length === 0) {
      const initialProgress = configs.map(config => ({
        user_id: userId,
        tournament_id: parseInt(tournament_id),
        tier_name: config.tier_name,
        tier_levels_remaining: config.tier_levels,
        ranking_points: 0
      }));
      
      const { data: newProgress, error: insertError } = await supabase
        .from('user_league_progress')
        .insert(initialProgress)
        .select();
      
      if (insertError) throw insertError;
      
      return res.json({ configs, progress: newProgress });
    }
    
    res.json({ configs, progress });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- ВСЕ УРОВНИ СПОСОБНОСТЕЙ (кешируется на фронте) ----------
app.get('/api/ability-levels', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('ability_levels')
      .select('*')
      .order('ability_id, level');
    
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- СПОСОБНОСТИ ПОЛЬЗОВАТЕЛЯ С ПОЛНЫМИ ДАННЫМИ ----------
app.get('/api/user/abilities/full', authenticate, async (req, res) => {
  try {
    const userId = req.user.userId;
    
    const { data: userAbilities, error: uaError } = await supabase
      .from('user_abilities')
      .select('ability_id, current_level')
      .eq('user_id', userId)
      .gt('current_level', 0);
    
    if (uaError) throw uaError;
    
    if (!userAbilities || userAbilities.length === 0) {
      return res.json([]);
    }
    
    const abilityIds = userAbilities.map(ua => ua.ability_id);
    
    const { data: abilities, error: aError } = await supabase
      .from('abilities')
      .select('*')
      .in('id', abilityIds);
    
    if (aError) throw aError;
    
    const { data: levels, error: lError } = await supabase
      .from('ability_levels')
      .select('*')
      .in('ability_id', abilityIds);
    
    if (lError) throw lError;
    
    const result = userAbilities.map(ua => {
      const ability = abilities.find(a => a.id === ua.ability_id);
      const levelData = levels?.find(l => l.ability_id === ua.ability_id && l.level === ua.current_level);
      return {
        ...ability,
        current_level: ua.current_level,
        level_data: levelData || null
      };
    });
    
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- РАСЧЁТ ДЕТАЛИЗАЦИИ БОЙЦОВ ----------
app.post('/api/fighters/calculate-details', authenticate, async (req, res) => {
  try {
    const { tournamentId, selections } = req.body;
    const userId = req.user.userId;
    
    if (!tournamentId || !selections || selections.length !== 5) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    
    const { data: userAbilitiesData } = await supabase
      .from('user_abilities')
      .select(`ability_id, current_level, abilities!inner (id, name, style, type, max_level, combo_required_style, combo_required_count)`)
      .eq('user_id', userId)
      .gt('current_level', 0);
    
    let userAbilities = [];
    if (userAbilitiesData && userAbilitiesData.length > 0) {
      const abilityIds = userAbilitiesData.map(ua => ua.ability_id);
      const { data: levels } = await supabase
        .from('ability_levels')
        .select('*')
        .in('ability_id', abilityIds);
      
      userAbilities = userAbilitiesData.map(ua => ({
        ...ua.abilities,
        current_level: ua.current_level,
        level_data: levels?.find(l => l.ability_id === ua.ability_id && l.level === ua.current_level) || null
      }));
    }
    
    const fighterNames = selections.map(s => s.fighter.Fighter);
    const { data: fightersData } = await supabase
      .from('fighters')
      .select('*')
      .eq('tournament_id', parseInt(tournamentId))
      .in('fighter_name', fighterNames);
    
    const { cards: enhancedCards, healthBonus } = applyPassiveAbilities(
      selections.map(sel => ({ ...sel, fighter: { ...sel.fighter } })),
      userAbilities,
      fightersData
    );
    
    let skillBonuses = {
      STYLE_STRIKER: 0,
      STYLE_GRAPPLER: 0,
      HEAD_COEF: 0,
      LEG_COEF: 0,      // ← НОВОЕ
      BODY_COEF: 0,     // ← НОВОЕ
      TD_COEF: 0,       // ← НОВОЕ
      SUB_COEF: 0       // ← НОВОЕ
    };
    
    if (userAbilities && userAbilities.length > 0) {
      userAbilities.forEach(ability => {
        if (ability.type === 'passive' && ability.level_data) {
          if (ability.level_data.striker_damage_bonus) {
            skillBonuses.STYLE_STRIKER += ability.level_data.striker_damage_bonus;
          }
          if (ability.level_data.grappler_damage_bonus) {
            skillBonuses.STYLE_GRAPPLER += ability.level_data.grappler_damage_bonus;
          }
          if (ability.level_data.head_damage_bonus) {
            skillBonuses.HEAD_COEF += ability.level_data.head_damage_bonus;
          }
          if (ability.level_data.leg_damage_bonus) {
            skillBonuses.LEG_COEF += ability.level_data.leg_damage_bonus;
          }
          if (ability.level_data.body_damage_bonus) {
            skillBonuses.BODY_COEF += ability.level_data.body_damage_bonus;
          }
          if (ability.level_data.takedown_damage_bonus) {
            skillBonuses.TD_COEF += ability.level_data.takedown_damage_bonus;
          }
          if (ability.level_data.submission_damage_bonus) {
            skillBonuses.SUB_COEF += ability.level_data.submission_damage_bonus;
          }
        }
      });
    }
    
    const KD_COEF = getCoef('KD_COEF') || 25;
    const TD_COEF = getCoef('TD_COEF') || 10;
    const SUB_COEF = getCoef('SUB_COEF') || 15;
    const HEAD_COEF = getCoef('HEAD_COEF') || 1;
    const BODY_COEF = getCoef('BODY_COEF') || 0.9;
    const LEG_COEF = getCoef('LEG_COEF') || 0.8;
    
    const fightersDetails = selections.map((selection, idx) => {
      const fighterData = fightersData?.find(f => f.fighter_name === selection.fighter.Fighter);
      const enhancedCard = enhancedCards[idx];
      
      if (!fighterData) {
        return {
          fighter: selection.fighter,
          weightClass: selection.weightClass,
          style: getFighterStyle(
            safeNumber(selection.fighter.Str),
            safeNumber(selection.fighter.Td),
            safeNumber(selection.fighter.Sub)
          ),
          baseDamage: {
            total: selection.fighter['Total Damage'] || 0,
            components: {}
          },
          pvpDamage: {
            total: enhancedCard?.fighter['Total Damage'] || 0,
            components: {}
          }
        };
      }
      
      const weightCoef = getWeightCoefficient(fighterData.weight_class);
      const wl = (fighterData.wl || 'lose').toLowerCase();
      let wkCoef = getCoef('LOSE_COEF') || 0.7;
      if (wl === 'win') wkCoef = getCoef('WIN_COEF') || 1.0;
      else if (wl === 'draw') wkCoef = getCoef('DRAW_COEF') || 0.9;
      
      const kd = safeNumber(fighterData.kd);
      const td = safeNumber(fighterData.td);
      const sub = safeNumber(fighterData.sub);
      const head = safeNumber(fighterData.head);
      const body = safeNumber(fighterData.body);
      const leg = safeNumber(fighterData.leg);
      
      const method = (fighterData.method || '').toUpperCase();
      let kdBonus = 0, subBonus = 0;
      if (wl === 'win') {
        if (method.includes('KO') || method.includes('TKO')) kdBonus = getCoef('KD_BONUS_WIN') || 40;
        else if (method.includes('SUB')) subBonus = getCoef('SUB_BONUS_WIN') || 35;
      }
      
      const baseComponents = {
        weightCoef: weightCoef,
        wkCoef: wkCoef,
        kdBonus: kdBonus,
        subBonus: subBonus,
        kdDamage: Math.round(kd * KD_COEF * weightCoef * wkCoef),
        tdDamage: Math.round(td * TD_COEF * weightCoef * wkCoef),
        subDamage: Math.round(sub * SUB_COEF * weightCoef * wkCoef),
        headDamage: Math.round(head * HEAD_COEF * weightCoef * wkCoef),
        bodyDamage: Math.round(body * BODY_COEF * weightCoef * wkCoef),
        legDamage: Math.round(leg * LEG_COEF * weightCoef * wkCoef)
      };
      
      const fighterStyle = getFighterStyle(
        safeNumber(selection.fighter.Str),
        safeNumber(selection.fighter.Td),
        safeNumber(selection.fighter.Sub)
      );
      
      let pvpStyleCoef = 1.0;
      if (fighterStyle === 'striker') {
        pvpStyleCoef = 1 + skillBonuses.STYLE_STRIKER / 100;
      } else if (fighterStyle === 'grappler') {
        pvpStyleCoef = 1 + skillBonuses.STYLE_GRAPPLER / 100;
      } else if (fighterStyle === 'universal') {
        pvpStyleCoef = 1 + (skillBonuses.STYLE_STRIKER + skillBonuses.STYLE_GRAPPLER) / 100;
      }
      
      const headCoefPvP = HEAD_COEF * (1 + skillBonuses.HEAD_COEF / 100);
      
      const pvpComponents = {
        weightCoef: weightCoef,
        wkCoef: wkCoef,
        kdBonus: kdBonus,
        subBonus: subBonus,
        kdDamage: Math.round(kd * KD_COEF * weightCoef * wkCoef * pvpStyleCoef),
        tdDamage: Math.round(td * TD_COEF * weightCoef * wkCoef * pvpStyleCoef * (1 + skillBonuses.TD_COEF / 100)),
        subDamage: Math.round(sub * SUB_COEF * weightCoef * wkCoef * pvpStyleCoef * (1 + skillBonuses.SUB_COEF / 100)),
        headDamage: Math.round(head * headCoefPvP * weightCoef * wkCoef * pvpStyleCoef),
        bodyDamage: Math.round(body * BODY_COEF * weightCoef * wkCoef * pvpStyleCoef * (1 + skillBonuses.BODY_COEF / 100)),
        legDamage: Math.round(leg * LEG_COEF * weightCoef * wkCoef * pvpStyleCoef * (1 + skillBonuses.LEG_COEF / 100))
      };
      
      return {
        fighter: {
          name: fighterData.fighter_name,
          weightClass: fighterData.weight_class,
          wl: wl,
          method: fighterData.method,
          kd: kd,
          td: td,
          sub: sub,
          head: head,
          body: body,
          leg: leg,
          str: safeNumber(fighterData.str),
          totalDamage: selection.fighter['Total Damage']
        },
        style: fighterStyle,
        baseDamage: {
          total: selection.fighter['Total Damage'] || 0,
          components: baseComponents
        },
        pvpDamage: {
          total: enhancedCard?.fighter['Total Damage'] || 0,
          components: pvpComponents
        }
      };
    });
    
    res.json({ fightersDetails, healthBonus });
  } catch (err) {
    console.error('❌ Error calculating fighter details:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- СПИСОК БОЙЦОВ UFC ----------

app.get('/api/ufc-fighters/list', async (req, res) => {
  try {
    let allFighters = [];
    let page = 0;
    const pageSize = 1000;
    let hasMore = true;
    
    while (hasMore) {
      const { data, error } = await supabase
        .from('ufc_fighters_list')
        .select('full_name, first_name, last_name')
        .order('full_name')
        .range(page * pageSize, (page + 1) * pageSize - 1);
      
      if (error) throw error;
      
      if (data && data.length > 0) {
        allFighters = [...allFighters, ...data];
        page++;
      }
      
      if (!data || data.length < pageSize) {
        hasMore = false;
      }
    }
    
    console.log(`📊 Загружено ${allFighters.length} бойцов из Supabase`);
    res.json(allFighters);
  } catch (err) {
    console.error('❌ Ошибка получения списка бойцов:', err);
    res.status(500).json({ error: err.message });
  }
});

// Синхронизация списка бойцов (только вставка, без очистки)
app.post('/api/ufc-fighters/sync', async (req, res) => {
  try {
    const { fighters } = req.body;
    if (!Array.isArray(fighters) || fighters.length === 0) {
      return res.status(400).json({ error: 'fighters array is required' });
    }

    console.log(`📥 [ufc-fighters/sync] Inserting ${fighters.length} fighters...`);

    const CHUNK_SIZE = 500;
    let inserted = 0;

    for (let i = 0; i < fighters.length; i += CHUNK_SIZE) {
      const chunk = fighters.slice(i, i + CHUNK_SIZE).map(f => ({
        first_name: String(f.first_name || '').trim(),
        last_name: String(f.last_name || '').trim(),
        full_name: String(f.full_name || '').trim()
      })).filter(f => f.first_name && f.last_name && f.full_name);

      if (chunk.length === 0) continue;

      const { error } = await supabase
        .from('ufc_fighters_list')
        .insert(chunk);

      if (error) {
        console.error(`❌ [ufc-fighters/sync] Chunk error:`, error);
        return res.status(500).json({ error: error.message });
      }
      inserted += chunk.length;
    }

    console.log(`✅ [ufc-fighters/sync] Done: ${inserted} fighters`);
    res.json({ success: true, count: inserted });
  } catch (err) {
    console.error('❌ [ufc-fighters/sync] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/ufc-fighters/clear', async (req, res) => {
  try {
    const { error } = await supabase
      .from('ufc_fighters_list')
      .delete()
      .neq('id', 0);
    
    if (error) throw error;
    
    console.log('✅ Таблица ufc_fighters_list очищена');
    res.json({ success: true });
  } catch (err) {
    console.error('❌ Ошибка очистки таблицы бойцов:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/ufc-fighters/count', async (req, res) => {
  try {
    const { count, error } = await supabase
      .from('ufc_fighters_list')
      .select('*', { count: 'exact', head: true });
    
    if (error) throw error;
    res.json({ count });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ========== МАГАЗИН ==========

app.get('/api/shop/card-pack/:league', authenticate, async (req, res) => {
  try {
    const { league } = req.params;
    const userId = req.user.userId;
    
    const itemName = `${league.toUpperCase()} Card Pack`;
    const { data: packConfig, error: configError } = await supabase
      .from('payments_card_packs')
      .select('*')
      .eq('item_name', itemName)
      .single();
    
    if (configError || !packConfig) {
      return res.status(404).json({ error: 'Card pack not found' });
    }
    
    const { data: tournament, error: tournamentError } = await supabase
      .from('tournaments')
      .select('id, name, date')
      .eq('league', league)
      .eq('status', 'completed')
      .order('date', { ascending: false })
      .limit(1)
      .single();
    
    if (tournamentError || !tournament) {
      return res.status(404).json({ error: 'No active tournament found for this league' });
    }
    
    const { data: userPurchase, error: purchaseError } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', itemName)
      .single();
    
    let currentPrice = packConfig.item_price;
    let reloadSecondsLeft = 0;
    let canPurchase = true;
    
    if (userPurchase) {
      const lastPurchase = new Date(userPurchase.last_purchase_time);
      const now = new Date();
      const reloadMinutes = packConfig.item_reload_time;
      const reloadMs = reloadMinutes * 60 * 1000;
      const timeSinceLastPurchase = now - lastPurchase;
      
      if (timeSinceLastPurchase < reloadMs) {
        currentPrice = userPurchase.current_price * 2;
        reloadSecondsLeft = Math.ceil((reloadMs - timeSinceLastPurchase) / 1000);
        canPurchase = true;
      } else {
        currentPrice = packConfig.item_price;
      }
    }
    
    res.json({
      itemName: packConfig.item_name,
      itemInfo: packConfig.item_info,
      basePrice: packConfig.item_price,
      currentPrice: currentPrice,
      reloadTimeMinutes: packConfig.item_reload_time,
      reloadSecondsLeft: reloadSecondsLeft,
      canPurchase: canPurchase,
      tournament: {
        id: tournament.id,
        name: tournament.name
      }
    });
  } catch (err) {
    console.error('❌ Error getting card pack info:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/shop/purchase-card-pack', authenticate, async (req, res) => {
  try {
    const { league, itemName, price } = req.body;
    const userId = req.user.userId;
    
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('coins')
      .eq('id', userId)
      .single();
    
    if (userError) throw userError;
    if (user.coins < price) {
      return res.status(400).json({ error: 'Not enough coins' });
    }
    
    const fullItemName = `${league.toUpperCase()} Card Pack`;
    const { data: packConfig, error: configError } = await supabase
      .from('payments_card_packs')
      .select('*')
      .eq('item_name', fullItemName)
      .single();
    
    if (configError || !packConfig) {
      return res.status(404).json({ error: 'Card pack not found' });
    }
    
    const { data: tournament, error: tournamentError } = await supabase
      .from('tournaments')
      .select('id, name')
      .eq('league', league)
      .eq('status', 'completed')
      .order('date', { ascending: false })
      .limit(1)
      .single();
    
    if (tournamentError || !tournament) {
      return res.status(404).json({ error: 'No active tournament found' });
    }
    
    const { data: fighters, error: fightersError } = await supabase
      .from('fighters')
      .select('fighter_name, weight_class')
      .eq('tournament_id', tournament.id);
    
    if (fightersError) throw fightersError;
    
    const fightersByWeight = {};
    fighters.forEach(fighter => {
      if (!fightersByWeight[fighter.weight_class]) {
        fightersByWeight[fighter.weight_class] = [];
      }
      fightersByWeight[fighter.weight_class].push(fighter);
    });
    
    const weightClasses = Object.keys(fightersByWeight);
    if (weightClasses.length < 5) {
      return res.status(400).json({ error: 'Not enough weight classes in tournament' });
    }
    
    const shuffledWeightClasses = [...weightClasses];
    for (let i = shuffledWeightClasses.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffledWeightClasses[i], shuffledWeightClasses[j]] = [shuffledWeightClasses[j], shuffledWeightClasses[i]];
    }
    const selectedWeightClasses = shuffledWeightClasses.slice(0, 5);
    
    const selections = [];
    for (const weightClass of selectedWeightClasses) {
      const weightFighters = fightersByWeight[weightClass];
      const randomIndex = Math.floor(Math.random() * weightFighters.length);
      const selectedFighter = weightFighters[randomIndex];
      
      const { data: fighterData, error: fighterDataError } = await supabase
        .from('fighters')
        .select('*')
        .eq('tournament_id', tournament.id)
        .eq('fighter_name', selectedFighter.fighter_name)
        .single();
      
      if (fighterDataError) throw fighterDataError;
      
      selections.push({
        weightClass: weightClass,
        fighter: {
          Fighter: fighterData.fighter_name,
          'W/L': fighterData.wl,
          'Total Damage': fighterData.total_damage,
          Str: fighterData.str,
          Td: fighterData.td,
          Sub: fighterData.sub,
          Method: fighterData.method,
          Round: fighterData.round,
          Time: fighterData.time,
          Head: fighterData.head,
          Body: fighterData.body,
          Leg: fighterData.leg,
          Kd: fighterData.kd
        }
      });
    }
    
    const { data: existingBet } = await supabase
      .from('bets')
      .select('id')
      .eq('user_id', userId)
      .eq('tournament_id', tournament.id)
      .eq('cancelled', false)
      .maybeSingle();
    
    const totalDamage = selections.reduce((sum, sel) => sum + (sel.fighter['Total Damage'] || 0), 0);
    
    if (existingBet) {
      await supabase
        .from('bets')
        .update({
          selections: selections,
          total_damage: totalDamage,
          bet_amount: 0,
          updated_at: new Date()
        })
        .eq('id', existingBet.id);
    } else {
      await supabase
        .from('bets')
        .insert({
          user_id: userId,
          tournament_id: tournament.id,
          bet_amount: 0,
          total_damage: totalDamage,
          selections: selections,
          cancelled: false,
          reward_accepted: false,
          rewards_created: false
        });
    }
    
    await supabase
      .from('users')
      .update({ coins: user.coins - price })
      .eq('id', userId);
    
    const now = new Date();
    const { data: existingPurchase } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', fullItemName)
      .maybeSingle();
    
    const isBasePrice = price === packConfig.item_price;
    
    if (existingPurchase) {
      const updateData = {
        current_price: price,
        purchase_count: existingPurchase.purchase_count + 1,
        tournament_id: tournament.id
      };
      
      if (isBasePrice) {
        updateData.last_purchase_time = now;
      }
      
      await supabase
        .from('user_purchases')
        .update(updateData)
        .eq('id', existingPurchase.id);
    } else {
      await supabase
        .from('user_purchases')
        .insert({
          user_id: userId,
          item_name: fullItemName,
          tournament_id: tournament.id,
          last_purchase_time: now,
          current_price: price,
          purchase_count: 1
        });
    }
    
    res.json({
      success: true,
      newCoins: user.coins - price,
      selections: selections,
      tournamentName: tournament.name
    });
  } catch (err) {
    console.error('❌ Error purchasing card pack:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========== МАГАЗИН - ИНФОРМАЦИЯ О БЕСПЛАТНОМ ПАКЕ ==========

app.post('/api/shop/free-pack-info', authenticate, async (req, res) => {
  try {
    const { league, itemName } = req.body;
    const userId = req.user.userId;
    
    const fullItemName = `${league.toUpperCase()} Card Pack Free`;
    console.log(`📊 Checking free pack info: ${fullItemName} for user ${userId}`);
    
    // 1. Проверяем конфигурацию бесплатного пака
    const { data: packConfig, error: configError } = await supabase
      .from('payments_card_packs')
      .select('*')
      .eq('item_name', fullItemName)
      .eq('item_price', 0)
      .single();
    
    if (configError || !packConfig) {
      console.error('❌ Free pack not found in config:', configError);
      return res.status(404).json({ error: 'Free card pack not found' });
    }
    
    // 2. Проверяем, не на таймере ли пользователь
    const { data: userPurchase, error: purchaseError } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', fullItemName)
      .maybeSingle();
    
    let reloadSecondsLeft = 0;
    
    if (userPurchase) {
      const lastPurchase = new Date(userPurchase.last_purchase_time);
      const now = new Date();
      const reloadMs = packConfig.item_reload_time * 60 * 1000;
      const timeSinceLastPurchase = now - lastPurchase;
      
      if (timeSinceLastPurchase < reloadMs) {
        reloadSecondsLeft = Math.ceil((reloadMs - timeSinceLastPurchase) / 1000);
        console.log(`⏳ Free pack on cooldown: ${reloadSecondsLeft}s remaining`);
      } else {
        console.log(`✅ Free pack available`);
      }
    } else {
      console.log(`✅ Free pack available (never claimed)`);
    }
    
    res.json({
      itemName: packConfig.item_name,
      itemInfo: packConfig.item_info,
      currentPrice: 0,
      reloadSecondsLeft: reloadSecondsLeft,
      reloadTimeMinutes: packConfig.item_reload_time,
      canClaim: reloadSecondsLeft === 0
    });
    
  } catch (err) {
    console.error('❌ Error getting free pack info:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========== МАГАЗИН - БЕСПЛАТНЫЙ ПАК ==========

app.post('/api/shop/claim-free-card-pack', authenticate, async (req, res) => {
  try {
    const { league, itemName } = req.body;
    const userId = req.user.userId;
    
    const fullItemName = `${league.toUpperCase()} Card Pack Free`;
    console.log(`🎁 Claiming free pack: ${fullItemName} for user ${userId}`);
    
    // 1. Проверяем конфигурацию бесплатного пака
    const { data: packConfig, error: configError } = await supabase
      .from('payments_card_packs')
      .select('*')
      .eq('item_name', fullItemName)
      .eq('item_price', 0)
      .single();
    
    if (configError || !packConfig) {
      console.error('❌ Free pack not found in config:', configError);
      return res.status(404).json({ error: 'Free card pack not found' });
    }
    
    // 2. Проверяем, не на таймере ли пользователь
    const { data: userPurchase, error: purchaseError } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', fullItemName)
      .maybeSingle();
    
    if (userPurchase) {
      const lastPurchase = new Date(userPurchase.last_purchase_time);
      const now = new Date();
      const reloadMs = packConfig.item_reload_time * 60 * 1000;
      const timeSinceLastPurchase = now - lastPurchase;
      
      if (timeSinceLastPurchase < reloadMs) {
        const reloadSecondsLeft = Math.ceil((reloadMs - timeSinceLastPurchase) / 1000);
        console.log(`⏳ Free pack on cooldown: ${reloadSecondsLeft}s remaining`);
        return res.status(400).json({ 
          error: 'Free pack is on cooldown',
          reloadSecondsLeft 
        });
      }
    }
    
    // 3. Получаем активный турнир
    const { data: tournament, error: tournamentError } = await supabase
      .from('tournaments')
      .select('id, name')
      .eq('league', league)
      .eq('status', 'completed')
      .order('date', { ascending: false })
      .limit(1)
      .single();
    
    if (tournamentError || !tournament) {
      console.error('❌ No active tournament found:', tournamentError);
      return res.status(404).json({ error: 'No active tournament found for this league' });
    }
    
    console.log(`📋 Tournament found: ${tournament.name} (id: ${tournament.id})`);
    
    // 4. Получаем всех бойцов турнира
    const { data: fighters, error: fightersError } = await supabase
      .from('fighters')
      .select('fighter_name, weight_class, *')
      .eq('tournament_id', tournament.id);
    
    if (fightersError) {
      console.error('❌ Error loading fighters:', fightersError);
      throw fightersError;
    }
    
    if (!fighters || fighters.length === 0) {
      return res.status(404).json({ error: 'No fighters found for this tournament' });
    }
    
    // 5. Группируем бойцов по весовым категориям
    const fightersByWeight = {};
    fighters.forEach(fighter => {
      if (!fightersByWeight[fighter.weight_class]) {
        fightersByWeight[fighter.weight_class] = [];
      }
      fightersByWeight[fighter.weight_class].push(fighter);
    });
    
    const weightClasses = Object.keys(fightersByWeight);
    if (weightClasses.length < 5) {
      return res.status(400).json({ error: 'Not enough weight classes in tournament' });
    }
    
    // 6. Выбираем 5 случайных весовых категорий
    const shuffledWeightClasses = [...weightClasses];
    for (let i = shuffledWeightClasses.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffledWeightClasses[i], shuffledWeightClasses[j]] = [shuffledWeightClasses[j], shuffledWeightClasses[i]];
    }
    const selectedWeightClasses = shuffledWeightClasses.slice(0, 5);
    
    // 7. Выбираем по одному случайному бойцу из каждой категории
    const selections = [];
    for (const weightClass of selectedWeightClasses) {
      const weightFighters = fightersByWeight[weightClass];
      const randomIndex = Math.floor(Math.random() * weightFighters.length);
      const selectedFighter = weightFighters[randomIndex];
      
      selections.push({
        weightClass: weightClass,
        fighter: {
          Fighter: selectedFighter.fighter_name,
          'W/L': selectedFighter.wl,
          'Total Damage': selectedFighter.total_damage,
          Str: selectedFighter.str,
          Td: selectedFighter.td,
          Sub: selectedFighter.sub,
          Method: selectedFighter.method,
          Round: selectedFighter.round,
          Time: selectedFighter.time,
          Head: selectedFighter.head,
          Body: selectedFighter.body,
          Leg: selectedFighter.leg,
          Kd: selectedFighter.kd
        }
      });
    }
    
    console.log(`🎴 Selected ${selections.length} fighters from ${selectedWeightClasses.length} weight classes`);
    
    // 8. Создаём или обновляем ставку (без списания монет)
    const totalDamage = selections.reduce((sum, sel) => sum + (sel.fighter['Total Damage'] || 0), 0);
    
    const { data: existingBet } = await supabase
      .from('bets')
      .select('id')
      .eq('user_id', userId)
      .eq('tournament_id', tournament.id)
      .eq('cancelled', false)
      .maybeSingle();
    
    if (existingBet) {
      await supabase
        .from('bets')
        .update({
          selections: selections,
          total_damage: totalDamage,
          bet_amount: 0,
          updated_at: new Date()
        })
        .eq('id', existingBet.id);
      console.log(`✅ Updated existing bet ${existingBet.id}`);
    } else {
      await supabase
        .from('bets')
        .insert({
          user_id: userId,
          tournament_id: tournament.id,
          bet_amount: 0,
          total_damage: totalDamage,
          selections: selections,
          cancelled: false,
          reward_accepted: false,
          rewards_created: false
        });
      console.log(`✅ Created new bet for tournament ${tournament.id}`);
    }
    
    // 9. Обновляем запись о получении бесплатного пака
    const now = new Date();
    const { data: existingPurchase } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', fullItemName)
      .maybeSingle();
    
    if (existingPurchase) {
      await supabase
        .from('user_purchases')
        .update({
          last_purchase_time: now,
          current_price: 0,
          purchase_count: existingPurchase.purchase_count + 1,
          tournament_id: tournament.id
        })
        .eq('id', existingPurchase.id);
      console.log(`✅ Updated purchase record, count: ${existingPurchase.purchase_count + 1}`);
    } else {
      await supabase
        .from('user_purchases')
        .insert({
          user_id: userId,
          item_name: fullItemName,
          tournament_id: tournament.id,
          last_purchase_time: now,
          current_price: 0,
          purchase_count: 1
        });
      console.log(`✅ Created purchase record`);
    }
    
    // 10. Возвращаем результат
    const { data: updatedUser, error: userError } = await supabase
  .from('users')
  .select('coins')
  .eq('id', userId)
  .single();

if (userError) {
  console.error('❌ Error fetching updated user:', userError);
}

// 11. Возвращаем результат
const reloadSeconds = packConfig.item_reload_time * 60; // в секундах

res.json({
  success: true,
  selections: selections,
  tournamentName: tournament.name,
  reloadSecondsLeft: reloadSeconds,
  newCoins: updatedUser?.coins || 0
});
    
  } catch (err) {
    console.error('❌ Error claiming free card pack:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========== МАГАЗИН - ВСЕ КОНФИГУРАЦИИ ПАКОВ ==========

app.get('/api/shop/packs', authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('payments_card_packs')
      .select('*')
      .order('id');
    
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('❌ Error getting pack configs:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========== МАГАЗИН - CURRENCY ==========

// Получение всех currency предметов
app.get('/api/shop/currency', authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('payments_currency')
      .select('*')
      .order('id');
    
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('❌ Error getting currency items:', err);
    res.status(500).json({ error: err.message });
  }
});

// Получение информации о конкретном currency предмете (с таймером)

app.post('/api/shop/currency-info', authenticate, async (req, res) => {
  try {
    const { itemName } = req.body;
    const userId = req.user.userId;
    
    console.log(`📊 Checking currency item info: ${itemName} for user ${userId}`);
    
    const { data: itemConfig, error: configError } = await supabase
      .from('payments_currency')
      .select('*')
      .eq('item_name', itemName)
      .single();
    
    if (configError || !itemConfig) {
      console.error('❌ Currency item not found:', configError);
      return res.status(404).json({ error: 'Currency item not found' });
    }
    
    const { data: userPurchase, error: purchaseError } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', itemName)
      .maybeSingle();
    
    let reloadSecondsLeft = 0;
    let currentPrice = itemConfig.item_coins_price;
    
    if (userPurchase) {
      const lastPurchase = new Date(userPurchase.last_purchase_time);
      const now = new Date();
      const reloadMs = itemConfig.item_reload_time * 60 * 1000;
      const timeSinceLastPurchase = now - lastPurchase;
      
      if (timeSinceLastPurchase < reloadMs) {
        currentPrice = userPurchase.current_price * 2;
        reloadSecondsLeft = Math.ceil((reloadMs - timeSinceLastPurchase) / 1000);
        console.log(`⏳ Currency item on cooldown: ${reloadSecondsLeft}s remaining, price doubled to ${currentPrice}`);
      } else {
        currentPrice = itemConfig.item_coins_price;
        console.log(`✅ Currency item available, base price: ${currentPrice}`);
      }
    } else {
      console.log(`✅ Currency item available (never purchased), base price: ${currentPrice}`);
    }
    
    res.json({
      itemName: itemConfig.item_name,
      itemInfo: itemConfig.item_info,
      itemCoinsPrice: itemConfig.item_coins_price,
      currentPrice: currentPrice,
      itemFiatPrice: itemConfig.item_fiat_price,
      ticketsAmount: itemConfig.tickets_amount,
      coinsAmount: itemConfig.coins_amount,
      reloadSecondsLeft: reloadSecondsLeft,
      reloadTimeMinutes: itemConfig.item_reload_time,
      canPurchase: reloadSecondsLeft === 0
    });
    
  } catch (err) {
    console.error('❌ Error getting currency item info:', err);
    res.status(500).json({ error: err.message });
  }
});

// Покупка currency предмета
app.post('/api/shop/purchase-currency', authenticate, async (req, res) => {
  try {
    const { itemName, price } = req.body;
    const userId = req.user.userId;
    
    console.log(`🪙 Purchasing currency item: ${itemName} for ${price} coins, user ${userId}`);
    
    const { data: itemConfig, error: configError } = await supabase
      .from('payments_currency')
      .select('*')
      .eq('item_name', itemName)
      .single();
    
    if (configError || !itemConfig) {
      console.error('❌ Currency item not found:', configError);
      return res.status(404).json({ error: 'Currency item not found' });
    }
    
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('coins, tickets')
      .eq('id', userId)
      .single();
    
    if (userError) throw userError;
    
    if (user.coins < price) {
      return res.status(400).json({ error: 'Not enough coins' });
    }
    
    // ❌ УБИРАЕМ ПРОВЕРКУ ТАЙМЕРА - ПОКУПКА ВСЕГДА РАЗРЕШЕНА
    const { data: userPurchase, error: purchaseError } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', itemName)
      .maybeSingle();
    
    const ticketsAmount = itemConfig.tickets_amount || 0;
    const coinsAmount = itemConfig.coins_amount || 0;
    
    // Списываем монеты, добавляем билеты и монеты
    const newCoins = user.coins - price + coinsAmount;
    const newTickets = user.tickets + ticketsAmount;
    
    await supabase
      .from('users')
      .update({ coins: newCoins, tickets: newTickets })
      .eq('id', userId);
    
    const now = new Date();
    const { data: existingPurchase } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', itemName)
      .maybeSingle();
    
    const isBasePrice = price === itemConfig.item_coins_price;
    
    if (existingPurchase) {
      const updateData = {
        current_price: price,
        purchase_count: existingPurchase.purchase_count + 1
      };
      
      if (isBasePrice || price === 0) {
        updateData.last_purchase_time = now;
        console.log(`✅ ${price === 0 ? 'Free' : 'Base'} price — resetting cooldown timer`);
      } else {
        console.log(`⚠️ Doubled price — NOT resetting cooldown timer`);
      }
      
      await supabase
        .from('user_purchases')
        .update(updateData)
        .eq('id', existingPurchase.id);
      console.log(`✅ Updated purchase record, count: ${existingPurchase.purchase_count + 1}`);
    } else {
      await supabase
        .from('user_purchases')
        .insert({
          user_id: userId,
          item_name: itemName,
          last_purchase_time: now,
          current_price: price,
          purchase_count: 1
        });
      console.log(`✅ Created purchase record`);
    }
    
    const reloadSeconds = itemConfig.item_reload_time * 60;
    
    res.json({
      success: true,
      newCoins: newCoins,
      newTickets: newTickets,
      ticketsAmount: ticketsAmount,
      coinsAmount: coinsAmount,
      reloadSecondsLeft: reloadSeconds,
      itemName: itemName
    });
    
  } catch (err) {
    console.error('❌ Error purchasing currency item:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========== МАГАЗИН - FIGHT PASS ==========

// Получение всех FIGHT PASS предметов
app.get('/api/shop/fight-pass', authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('payments_fight_pass')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('❌ Error getting fight pass items:', err);
    res.status(500).json({ error: err.message });
  }
});

// Получение информации о FIGHT PASS предмете
app.post('/api/shop/fight-pass-info', authenticate, async (req, res) => {
  try {
    const { itemName } = req.body;
    const userId = req.user.userId;
    
    console.log(`📊 Checking fight pass item info: ${itemName} for user ${userId}`);
    
    const { data: itemConfig, error: configError } = await supabase
      .from('payments_fight_pass')
      .select('*')
      .eq('item_name', itemName)
      .single();
    
    if (configError || !itemConfig) {
      console.error('❌ Fight pass item not found:', configError);
      return res.status(404).json({ error: 'Fight pass item not found' });
    }
    
    // Проверяем, есть ли у пользователя активная подписка
    const { data: activePass, error: passError } = await supabase
      .from('user_fight_pass')
      .select('id, expires_at')
      .eq('user_id', userId)
      .eq('item_id', itemConfig.id)
      .eq('is_active', true)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    
    const hasActivePass = !!activePass;
    let timeLeftSeconds = 0;
    
    if (hasActivePass) {
      const now = new Date();
      const expiry = new Date(activePass.expires_at);
      timeLeftSeconds = Math.max(0, Math.floor((expiry.getTime() - now.getTime()) / 1000));
      console.log(`✅ User has active Fight Pass, expires in ${timeLeftSeconds}s`);
    }
    
    // Проверяем cooldown
    const { data: userPurchase, error: purchaseError } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', itemName)
      .maybeSingle();
    
    let reloadSecondsLeft = 0;
    let currentPrice = itemConfig.item_coins_price;
    
    if (userPurchase && !hasActivePass) {
      const lastPurchase = new Date(userPurchase.last_purchase_time);
      const now = new Date();
      const reloadMs = itemConfig.item_reload_time * 60 * 1000;
      const timeSinceLastPurchase = now - lastPurchase;
      
      if (timeSinceLastPurchase < reloadMs) {
        currentPrice = userPurchase.current_price * 2;
        reloadSecondsLeft = Math.ceil((reloadMs - timeSinceLastPurchase) / 1000);
        console.log(`⏳ Fight pass on cooldown: ${reloadSecondsLeft}s`);
      }
    }
    
    res.json({
      itemName: itemConfig.item_name,
      itemInfo: itemConfig.item_info,
      itemDescription: itemConfig.item_description,
      itemCoinsPrice: itemConfig.item_coins_price,
      currentPrice: currentPrice,
      itemFiatPrice: itemConfig.item_fiat_price,
      expMultiplier: itemConfig.exp_multiplier || 1.0,
      durationDays: itemConfig.duration_days || 1,
      reloadSecondsLeft: reloadSecondsLeft,
      reloadTimeMinutes: itemConfig.item_reload_time,
      hasActivePass: hasActivePass,
      timeLeftSeconds: timeLeftSeconds,
      canPurchase: reloadSecondsLeft === 0 && !hasActivePass
    });
    
  } catch (err) {
    console.error('❌ Error getting fight pass item info:', err);
    res.status(500).json({ error: err.message });
  }
});

// Покупка FIGHT PASS
app.post('/api/shop/purchase-fight-pass', authenticate, async (req, res) => {
  try {
    const { itemName, price } = req.body;
    const userId = req.user.userId;
    
    console.log(`🎖️ Purchasing fight pass: ${itemName} for ${price} coins, user ${userId}`);
    
    const { data: itemConfig, error: configError } = await supabase
      .from('payments_fight_pass')
      .select('*')
      .eq('item_name', itemName)
      .single();
    
    if (configError || !itemConfig) {
      console.error('❌ Fight pass item not found:', configError);
      return res.status(404).json({ error: 'Fight pass item not found' });
    }
    
    // Проверяем активную подписку
    const { data: activePass, error: passError } = await supabase
      .from('user_fight_pass')
      .select('id')
      .eq('user_id', userId)
      .eq('item_id', itemConfig.id)
      .eq('is_active', true)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    
    if (activePass) {
      return res.status(400).json({ error: 'You already have an active Fight Pass' });
    }
    
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('coins')
      .eq('id', userId)
      .single();
    
    if (userError) throw userError;
    
    if (price > 0 && user.coins < price) {
      return res.status(400).json({ error: 'Not enough coins' });
    }
    
    // Списываем монеты
    const newCoins = user.coins - price;
    await supabase
      .from('users')
      .update({ coins: newCoins })
      .eq('id', userId);
    
    // Активируем подписку
    const now = new Date();
    const expiresAt = new Date(now);
    expiresAt.setDate(expiresAt.getDate() + itemConfig.duration_days);
    
    await supabase
      .from('user_fight_pass')
      .insert({
        user_id: userId,
        item_id: itemConfig.id,
        purchased_at: now.toISOString(),
        expires_at: expiresAt.toISOString(),
        is_active: true
      });
    
    console.log(`✅ Fight Pass activated for user ${userId}, expires at ${expiresAt.toISOString()}`);
    
    // Обновляем запись о покупке
    const { data: existingPurchase } = await supabase
      .from('user_purchases')
      .select('*')
      .eq('user_id', userId)
      .eq('item_name', itemName)
      .maybeSingle();
    
    if (existingPurchase) {
      await supabase
        .from('user_purchases')
        .update({
          current_price: price,
          purchase_count: existingPurchase.purchase_count + 1,
          last_purchase_time: now.toISOString()
        })
        .eq('id', existingPurchase.id);
    } else {
      await supabase
        .from('user_purchases')
        .insert({
          user_id: userId,
          item_name: itemName,
          last_purchase_time: now.toISOString(),
          current_price: price,
          purchase_count: 1
        });
    }
    
    res.json({
      success: true,
      newCoins: newCoins,
      expiresAt: expiresAt.toISOString(),
      durationDays: itemConfig.duration_days,
      expMultiplier: itemConfig.exp_multiplier || 1.0,
      itemName: itemName
    });
    
  } catch (err) {
    console.error('❌ Error purchasing fight pass:', err);
    res.status(500).json({ error: err.message });
  }
});

// Проверка статуса FIGHT PASS
app.get('/api/user/fight-pass-status', authenticate, async (req, res) => {
  try {
    const userId = req.user.userId;
    
    const { data: activePass, error: passError } = await supabase
      .from('user_fight_pass')
      .select(`
        id,
        purchased_at,
        expires_at,
        is_active,
        payments_fight_pass!inner (
          id,
          item_name,
          item_info,
          exp_multiplier,
          duration_days
        )
      `)
      .eq('user_id', userId)
      .eq('is_active', true)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    
    if (passError) throw passError;
    
    if (activePass) {
      const now = new Date();
      const expiry = new Date(activePass.expires_at);
      const timeLeftSeconds = Math.max(0, Math.floor((expiry.getTime() - now.getTime()) / 1000));
      
      res.json({
        hasActivePass: true,
        itemName: activePass.payments_fight_pass.item_name,
        expMultiplier: activePass.payments_fight_pass.exp_multiplier || 1.0,
        expiresAt: activePass.expires_at,
        timeLeftSeconds: timeLeftSeconds,
        durationDays: activePass.payments_fight_pass.duration_days
      });
    } else {
      res.json({
        hasActivePass: false
      });
    }
    
  } catch (err) {
    console.error('❌ Error checking fight pass status:', err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(port, () => console.log(`Server running on port ${port}`));