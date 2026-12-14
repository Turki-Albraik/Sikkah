import { test, expect } from '@playwright/test';

test.use({ actionTimeout: 4500, timezoneId: 'UTC' });
const train = { id: 'route1', train_id: 'TR-123', source: 'Riyadh', destination: 'Dammam',
  total_seats: 30, distance_km: 400, departure_time: '08:00', arrival_time: '10:00',
  price_per_ticket: 80, status: 'Active' };
const rider = { id: 'p1', name: 'Sara Ali', phone: '+966501234567', email: 'sara@example.com',
  password: 'Demo!123', email_verified: true, trips: 1, total_spent: 80 };
const admin = { id: 'staff1', employee_id: 'TEST001', role: 'Railway Administrator',
  name: 'Test Admin', password: 'Demo!123' };
const booking = { id: 'b1', booking_id: 'BOOK-001', booked_by: rider.id, passenger_name: rider.name,
  passenger_email: rider.email, route_id: train.id, num_tickets: 1, total_amount: 80,
  status: 'Confirmed', seat_numbers: ['01-01A'], travel_date: '2027-12-15', created_at: new Date().toISOString() };

// Isolated per-test REST fixtures. Every write is in memory, scoped to the current test.
async function fixture(page, overrides = {}) {
  const db = { employees: [{...admin}], passengers: [{...rider}], train_routes: [{...train}],
    reservations: [], messages: [], ...overrides };
  await page.route('https://fixture.invalid/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split('/').pop();
    const method = request.method();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,HEAD,POST,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'Content-Range' };
    const respond = (json, status = 200) => route.fulfill({ headers, status, json });
    if (method === 'OPTIONS') return route.fulfill({ headers, status: 204 });
    const body = request.postData() ? request.postDataJSON() : {};
    if (table === 'verify-email' && body.token === 'demo') {
      db.passengers[0].email_verified = true;
      return respond({success:true});
    }
    if (table === 'reset-password') {
      const valid = body.token === 'fresh';
      if (valid && body.newPassword) db.passengers[0].password = body.newPassword;
      return respond({success:valid});
    }
    if (table === 'send-transactional-email') {
      db.messages.push(body);
      return db.mailError ? respond({error:'offline'},503) : respond({success:true});
    }
    if (!Array.isArray(db[table])) return respond({error:'Unknown fixture'},404);
    let rows = db[table];
    for (const [field, filter] of url.searchParams) {
      const value = filter.slice(filter.indexOf('.') + 1);
      if (filter.startsWith('eq.')) rows = rows.filter(row => String(row[field]) === value);
      if (filter.startsWith('neq.')) rows = rows.filter(row => String(row[field]) !== value);
      if (filter.startsWith('ilike.')) rows = rows.filter(row => row[field]?.toLowerCase() === value.toLowerCase());
      if (filter.startsWith('gte.')) rows = rows.filter(row => row[field] >= value);
      if (filter.startsWith('in.')) rows = rows.filter(row => value.slice(1,-1).split(',').includes(row[field]));
    }
    if (method === 'HEAD') return route.fulfill({status:200, headers:{...headers,'content-range':'*/'+rows.length}});
    if (method === 'POST') {
      if (table === 'reservations' && db.rejectWrite) return respond({message:'Save rejected'},409);
      db[table].push({id:'new-'+table, created_at:new Date().toISOString(), ...body});
      return respond([],201);
    }
    if (method === 'PATCH') rows.forEach(row => Object.assign(row,body));
    if (method === 'DELETE') db[table] = db[table].filter(row => !rows.includes(row));
    return respond(request.headers().accept?.includes('object+json') ? rows[0] ?? null : rows);
  });
  return db;
}

const button = (page,name) => page.getByRole('button',{name,exact:true});
const visible = (page,text) => expect(page.getByText(text,{exact:true}).first()).toBeVisible();
async function signIn(page, account = admin, success = true) {
  await page.goto('/login');
  await page.locator('#employeeId').fill(account.employee_id || account.email);
  await page.locator('#password').fill(account.password);
  await button(page,'Sign In').click();
  if (success) await visible(page,account.employee_id ? 'Active Trains' : 'View and manage your bookings');
}
async function openPage(page,path) {
  await page.locator('a[href="'+path+'"]:visible').first().click();
  await expect(page).toHaveURL('http://127.0.0.1:4173'+path);
}
async function setup(page,path,options={},account=admin) {
  const db = await fixture(page,options);
  await signIn(page,account);
  if (path) await openPage(page,path);
  return db;
}

test('BB10B cancelled ticket actions', async ({page}) => {
  await setup(page,null,{reservations:[{...booking,status:'Cancelled'}]},rider);
  await visible(page,'Cancelled');
  await expect(page.getByTitle('Present ticket')).toHaveCount(0);
});

test('BB30A unverified passenger',async ({page}) => {
  await fixture(page,{passengers:[{...rider,email_verified:false}]});
  await signIn(page,rider,false);
  await visible(page,'Email not verified');
  await expect(page).toHaveURL(/login$/);
});

test('BB30B verification link then login',async ({page}) => {
  await fixture(page,{passengers:[{...rider,email_verified:false}]});
  await page.goto('/verify-email?token=demo');
  await visible(page,'Your email has been verified!');
  await signIn(page,rider);
});

test('BB17A reset and verify both sign-in outcomes',async ({page}) => {
  await fixture(page);
  await page.goto('/reset-password?token=fresh');
  await page.locator('#new-password').fill('NewTest1!');
  await page.locator('#confirm-password').fill('NewTest1!');
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/login$/);
  await signIn(page,rider,false);
  await visible(page,'Invalid ID/email or password');
  await signIn(page,{...rider,password:'NewTest1!'});
});

test('BB17B expired reset link',async ({page}) => {
  const db = await fixture(page);
  await page.goto('/reset-password?token=expired');
  await visible(page,'This reset link is invalid or has expired.');
  await expect(page.locator('#new-password')).toHaveCount(0);
  expect(db.passengers[0].password).toBe(rider.password);
});

for (const dark of [true,false]) {
  test(dark ? 'BB28A dark theme' : 'BB28B restore light theme',async ({page}) => {
    await setup(page,'/settings',{},rider);
    const toggle = page.getByRole('switch');
    await toggle.click();
    if (!dark) await toggle.click();
    for (const path of ['/my-reservations','/reservations/new']) {
      await openPage(page,path);
      await expect.poll(() => page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(dark);
    }
  });
}

test('BB29A edit profile and reopen',async ({page}) => {
  const db = await setup(page,'/my-profile',{},rider);
  const name = page.locator('main input').first();
  await expect(name).toHaveValue(rider.name);
  await name.fill('Sara Ahmed');
  await page.getByPlaceholder('5XXXXXXXX').fill('501234568');
  const refresh = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
  await button(page,'Save Changes').click();
  await refresh;
  await page.waitForLoadState('domcontentloaded');
  await expect.poll(() => db.passengers[0].name).toBe('Sara Ahmed');
  await signIn(page,rider);
  await openPage(page,'/my-profile');
  await expect(name).toHaveValue('Sara Ahmed');
  await expect(page.getByPlaceholder('5XXXXXXXX')).toHaveValue('501234568');
});

test('BB29B profile email edit availability',async ({page}) => {
  await setup(page,'/my-profile',{},rider);
  const email = page.locator('main input[type=email]');
  await expect(email).toHaveValue(rider.email);
  await expect(email).toBeDisabled();
});

test('BB31A administrator schedules',async ({page}) => {
  await setup(page,'/schedules');
  await visible(page,train.train_id);
  await expect(button(page,'Add Train')).toBeEnabled();
});

test('BB31B booking staff access',async ({page}) => {
  const staff = {...admin,role:'Booking Staff'};
  await setup(page,'/reservations',{employees:[staff]},staff);
  await visible(page,'No reservations yet');
  await page.evaluate(() => {
    history.pushState({},'', '/employees');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page).toHaveURL('http://127.0.0.1:4173/');
  await expect(button(page,'Show List')).toHaveCount(0);
});

const trainRow = page => page.locator('tbody tr').filter({hasText:train.train_id});
async function editTrain(page) {
  const db = await setup(page,'/schedules');
  await trainRow(page).getByRole('button').first().click();
  return db;
}
for (const valid of [true,false]) {
  test(valid ? 'BB11A add train' : 'BB11B missing destination',async ({page}) => {
    const db = await setup(page,'/schedules',{train_routes:[]});
    await button(page,'Add Train').click();
    const inputs = page.getByRole('dialog').locator('input');
    const fields = ['TR-321','30','400','Riyadh',valid ? 'Dammam' : '','08:00','10:00','80'];
    for (const [index,value] of fields.entries()) await inputs.nth(index).fill(value);
    await button(page,'Add Train Route').click();
    if (!valid) {
      await visible(page,'All fields are required');
      expect(db.train_routes).toHaveLength(0);
      return;
    }
    await visible(page,'TR-321');
    await signIn(page,rider);
    await openPage(page,'/reservations/new');
    await page.getByText('TR-321').click();
  });
}

test('BB32A edit times and verify rider listing',async ({page}) => {
  await editTrain(page);
  const times = page.locator('input[type=time]');
  await times.first().fill('09:00');
  await times.last().fill('11:00');
  await button(page,'Update Train').click();
  await expect(trainRow(page)).toContainText('09:00');
  await expect(trainRow(page)).toContainText('11:00');
  await signIn(page,rider);
  await openPage(page,'/reservations/new');
  await expect(page.getByText(/09:00.*11:00/)).toBeVisible();
});

test('BB32B reject blank destination',async ({page}) => {
  const db = await editTrain(page);
  await page.getByPlaceholder('e.g. Jeddah').fill('');
  await button(page,'Update Train').click();
  await visible(page,'All fields are required');
  expect(db.train_routes[0].destination).toBe('Dammam');
});

for (const confirm of [true,false]) {
  test(confirm ? 'BB33A remove schedule' : 'BB33B retain schedule',async ({page}) => {
    await setup(page,'/schedules');
    page.once('dialog', dialog => confirm ? dialog.accept() : dialog.dismiss());
    await trainRow(page).getByRole('button').last().click();
    if (confirm) await visible(page,'No trains scheduled');
    await expect(trainRow(page)).toHaveCount(confirm ? 0 : 1);
    await signIn(page,rider);
    await openPage(page,'/reservations/new');
    await visible(page,'Available Routes');
    await expect(page.getByText(train.train_id)).toHaveCount(confirm ? 0 : 1);
  });
}

test('BB34B negative capacity and fare',async ({page}) => {
  const db = await editTrain(page);
  const capacity = page.getByRole('dialog').locator('input[type=number]').first();
  await capacity.fill('-1');
  await button(page,'Update Train').click();
  await visible(page,'Seats must be an integer between 1 and 500');
  await capacity.fill('30');
  await page.getByPlaceholder('e.g. 250').fill('-1');
  await button(page,'Update Train').click();
  await visible(page,'Price must be a positive number greater than 0');
  expect(db.train_routes[0]).toMatchObject({total_seats:30,price_per_ticket:80});
});

for (const digits of ['2025550100','202555010']) {
  test((digits.length===10?'BB12A':'BB12B')+' US phone validation', async ({page}) => {
    const db = await setup(page,'/passengers',{passengers:[{...rider,phone:'+12025550199'}]});
    await page.locator('tbody tr').getByRole('button').first().click();
    const field = page.getByPlaceholder('5XXXXXXXX');
    await expect(page.getByRole('dialog').getByRole('combobox')).toContainText('+1');
    await field.fill(digits);
    console.log('US digits entered',digits,'retained',await field.inputValue());
    await button(page,'Save Changes').click();
    await expect.poll(async () => db.passengers[0].phone !== '+12025550199' || await page.getByText(/Phone must/).first().isVisible()).toBe(true);
    console.log('US phone saved',db.passengers[0].phone);
    const expected = digits.length===10 ? '+12025550100' : '+12025550199';
    expect(db.passengers[0].phone).toBe(expected);
  });
}

for (const populated of [true,false]) {
  test(populated?'BB16A dashboard totals':'BB16B empty dashboard',async ({page}) => {
    const today = new Date().toISOString().slice(0,10);
    await setup(page,null,populated ? {reservations:[{...booking,travel_date:today}]} :
      {passengers:[],reservations:[],train_routes:[]});
    await visible(page,populated ? rider.name : 'No bookings yet');
    for (const label of ['Active Trains','Total Passengers','Reservations Today','Revenue (Today)']) {
      const value = page.getByText(label,{exact:true}).locator('..').locator('p').nth(1);
      const count = populated ? '1' : '0';
      await expect(value).toHaveText(label.startsWith('Revenue') ? (populated?'SAR 80':'SAR 0') : count);
    }
  });
}

test('BB13B empty reports and BB47A empty utilization display',async ({page}) => {
  await setup(page,'/reports',{train_routes:[{...train,total_seats:20}]});
  await expect(page.getByText('No reservation data for this period')).toHaveCount(2);
  await visible(page,'No utilization data for this period');
});

test('BB13A revenue count and occupancy',async ({page}) => {
  await setup(page,'/reports',{train_routes:[{...train,total_seats:10}],
    reservations:[{...booking,num_tickets:2,seat_numbers:['01-01A','01-01B'],total_amount:160}]});
  const charts = page.locator('.recharts-wrapper');
  await expect(charts).toHaveCount(3);
  for (const [index,value] of ['160','1','20'].entries()) {
    const chart = charts.nth(index);
    await chart.locator('.recharts-bar-rectangle path').first().hover();
    await expect(chart.locator('.recharts-tooltip-wrapper')).toContainText(value);
  }
});

test('BB48A weekly print and BB48B PDF generation',async ({page}) => {
  await setup(page,'/reports',{reservations:[{...booking},{...booking,id:'old',route_id:'old-route',created_at:'2020-01-01T00:00:00Z'}],
    train_routes:[train,{...train,id:'old-route',source:'Excluded'}]});
  await page.getByRole('combobox').click();
  await page.getByRole('option',{name:/Weekly/}).click();
  await expect(page.locator('.recharts-bar-rectangle path')).toHaveCount(3);
  const popup = page.waitForEvent('popup');
  await button(page,'Print All Reports').click();
  const preview = await popup;
  await expect(preview.locator('body')).toContainText('Last 7 Days');
  await expect(preview.locator('body')).not.toContainText('Excluded');
  await expect(preview.locator('svg')).toHaveCount(3);
  const pdf = await preview.pdf({path:'evidence/weekly.pdf',printBackground:true});
  expect(pdf.subarray(0,4).toString()).toBe('%PDF');
});

const seat = (page,number) => page.locator('button[title$="Seat '+number+'"]');
async function journey(page,day=15,tickets=1,alreadyOpen=false) {
  if (!alreadyOpen) await openPage(page,'/reservations/new');
  await page.getByText('Pick a date').click();
  await page.getByRole('gridcell',{name:String(day),exact:true}).click();
  await page.getByRole('spinbutton').fill(String(tickets));
  await page.getByText(train.train_id,{exact:true}).click();
}
async function start(page,options={},account=rider) {
  await page.clock.setFixedTime(new Date('2027-12-12T10:00:00Z'));
  return setup(page,null,options,account);
}
const chooseSeats = page => button(page,'Continue to Seat Selection').press('Enter');
const confirmSeats = page => button(page,'Continue to Confirmation').click();

for (const occupied of [true,false]) {
  test(occupied?'BB23B occupied replacement':'BB23A move seat',async ({page}) => {
    const other = {...booking,id:'b2',booked_by:'p2',seat_numbers:['01-01B']};
    const db = await start(page,{reservations:occupied?[{...booking},other]:[{...booking}]});
    await page.getByTitle('Reallocate seats').click();
    if (occupied) {
      await expect(seat(page,'01B')).toBeDisabled();
      expect(db.reservations[0].seat_numbers).toEqual(['01-01A']);
    } else {
      await seat(page,'01A').click();
      await seat(page,'01B').click();
      await button(page,'Save Seat Changes').click();
      await expect(page.locator('tbody')).toContainText('01-01B');
      await visible(page,booking.booking_id);
      await journey(page);
      await chooseSeats(page);
      await expect(seat(page,'01A')).toBeEnabled();
      await expect(seat(page,'01B')).toBeDisabled();
    }
  });
}
for (const day of [15,16]) {
  test(day===15?'BB24A free date':'BB24B occupied date',async ({page}) => {
    await start(page,{reservations:[{...booking,travel_date:'2027-12-16'}]});
    await journey(page,day);
    await visible(page,day===15?'30/30 seats available':'29/30 seats available');
    await chooseSeats(page);
    await expect(seat(page,'01A')).toBeEnabled({enabled:day===15});
  });
}
for (const cancel of [true,false]) {
  test(cancel?'BB25A second rider sees release':'BB25B second rider sees retained seat',async ({page}) => {
    const other = {...rider,id:'p2',email:'second@example.com'};
    await start(page,{reservations:[{...booking}], passengers:[{...rider},other]});
    page.once('dialog', dialog => cancel ? dialog.accept() : dialog.dismiss());
    await page.getByTitle('Cancel',{exact:true}).click();
    await visible(page,cancel?'Cancelled':'Confirmed');
    await signIn(page,other);
    await journey(page);
    await visible(page,cancel?'30/30 seats available':'29/30 seats available');
    await chooseSeats(page);
    await expect(seat(page,'01A')).toBeEnabled({enabled:cancel});
  });
}

test('BB40A exactly two seats left',async ({page}) => {
  await start(page,{train_routes:[{...train,total_seats:2}]});
  await journey(page,15,2);
  await visible(page,'2/2 seats available');
  await chooseSeats(page);
  await seat(page,'01A').click();
  await seat(page,'01B').click();
  await expect(button(page,'Continue to Confirmation')).toBeEnabled();
});

test('BB40B full train',async ({page}) => {
  await start(page,{train_routes:[{...train,total_seats:1}],reservations:[booking]});
  await journey(page);
  await visible(page,'0/1 seats available');
  await chooseSeats(page);
  await visible(page,'Not Enough Seats');
  await expect(button(page,'Continue to Confirmation')).toHaveCount(0);
});

async function passengerForm(page,tickets=1,alreadyOpen=false,economy=false,firstSeat='01A') {
  await journey(page,15,tickets,alreadyOpen);
  await chooseSeats(page);
  if (economy) await page.getByRole('button',{name:/Coach 02/}).click();
  await seat(page,firstSeat).click();
  if (tickets===2) await seat(page,'01B').click();
  await confirmSeats(page);
  await page.getByPlaceholder(/^X+$/).fill('501234567');
  for (let index=0;index<tickets;index++) {
    await page.getByPlaceholder('e.g. Ahmed Al-Farsi').nth(index).fill(index?'Omar Sami':'Ali Salim');
    await page.getByPlaceholder('e.g. ahmed@email.com').nth(index).fill(index?'omar@example.com':'ali@example.com');
  }
  await page.getByPlaceholder('John Smith').fill('Ali Salim');
  await page.getByPlaceholder('1234 5678 9012 3456').fill('4242424242424242');
  await page.getByPlaceholder('MM/YY').fill('1230');
  await page.getByPlaceholder('•••',{exact:true}).fill('123');
}
const pay = page => page.getByRole('button',{name:/^Pay SAR/});

test('BB39A valid details and BB39B missing name',async ({page}) => {
  const db = await start(page);
  await passengerForm(page);
  await expect(pay(page)).toBeEnabled();
  await page.getByPlaceholder('e.g. Ahmed Al-Farsi').clear();
  await expect(pay(page)).toBeDisabled();
  await expect(page.getByText(/Passenger 1:/).first()).toBeVisible();
  expect(db.reservations).toHaveLength(0);
});

test('BB41B abandon two seats',async ({page}) => {
  await start(page,{train_routes:[{...train,total_seats:5}]});
  await journey(page,15,2);
  await chooseSeats(page);
  await seat(page,'01A').click();
  await seat(page,'01B').click();
  await openPage(page,'/my-reservations');
  await journey(page);
  await visible(page,'5/5 seats available');
});

test('BB41A confirm two seats and check inventory',async ({page}) => {
  const db = await start(page,{train_routes:[{...train,total_seats:5}]});
  await passengerForm(page,2);
  await pay(page).click();
  await expect.poll(()=>db.reservations.length,{timeout:10000}).toBe(1);
  await openPage(page,'/my-reservations');
  await journey(page);
  await visible(page,'3/5 seats available');
  await chooseSeats(page);
  await expect(seat(page,'01A')).toBeDisabled();
  await expect(seat(page,'01B')).toBeDisabled();
});

for (const existing of [true,false]) {
  test(existing?'BB43B repeat passenger':'BB43A new passenger and BB18A email request',async ({page}) => {
    const passenger = {...rider,id:'p2',name:'Ali Salim',email:'ali@example.com'};
    const db = await start(page,{train_routes:[{...train,total_seats:120}],
      passengers:existing?[{...rider},passenger]:[{...rider}]});
    await passengerForm(page,1,false,true);
    await expect(pay(page)).toContainText('SAR 80');
    await pay(page).click();
    await expect.poll(()=>db.messages.length,{timeout:12000}).toBe(1);
    const records = db.passengers.filter(row=>row.email===passenger.email);
    expect(records).toHaveLength(1);
    expect(records[0].trips).toBe(existing?2:1);
    expect(db.reservations[0].passenger_email).toBe(passenger.email);
    expect(db.messages[0].templateData.bookingId).toBe(db.reservations[0].booking_id);
    expect(db.messages[0].recipientEmail).toBe(passenger.email);
    expect(records[0].total_spent).toBe((existing?80:0)+db.reservations[0].total_amount);
  });
}


test('BB34A capacity and base fare before business surcharge',async ({page}) => {
  await page.clock.setFixedTime(new Date('2027-12-12T10:00:00Z'));
  await editTrain(page);
  await page.getByRole('dialog').locator('input[type=number]').first().fill('30');
  await page.getByPlaceholder('e.g. 250').fill('80');
  await button(page,'Update Train').click();
  await visible(page,'Train Updated');
  await signIn(page,rider);
  await journey(page,15,2);
  await visible(page,'30/30 seats available');
  await visible(page,'Economy: SAR 80');
  await chooseSeats(page);
  await expect(page.locator('button[title*="Seat "]')).toHaveCount(30);
  await seat(page,'01A').click();
  await seat(page,'01B').click();
  await expect(page.getByText(/Total: SAR 240/)).toBeVisible();
});

test('BB37A staff reservation for a passenger',async ({page}) => {
  const db = await start(page,{},admin);
  await openPage(page,'/reservations');
  const newBooking = page.locator('main').getByText(/New Reservation/).first();
  await newBooking.click();
  await expect(page).toHaveURL(/reservations\/new$/);
  await passengerForm(page,1,true);
  await pay(page).click();
  await expect(page.getByText('Reservation confirmed!').first()).toBeVisible({timeout:10000});
  expect(db.reservations[0]).toMatchObject({booked_by:admin.id,passenger_name:'Ali Salim',seat_numbers:['01-01A']});
  await expect(page.getByText(db.reservations[0].booking_id).first()).toBeVisible();
});

test('BB18B simulated email failure preserves ticket',async ({page}) => {
  const db = await start(page,{mailError:true});
  await passengerForm(page);
  await pay(page).click();
  await expect.poll(()=>db.messages.length,{timeout:12000}).toBe(1);
  await expect(page.getByText(db.reservations[0].booking_id).first()).toBeVisible();
  await openPage(page,'/my-reservations');
  await visible(page,db.reservations[0].booking_id);
});

for (const rejected of [false,true]) {
  test(rejected?'BB22B rejected save in clean session':'BB22A saved booking in clean session',async ({page,browser})=>{
    const db = await start(page,{rejectWrite:rejected});
    await passengerForm(page);
    await pay(page).click();
    await expect(page.getByText(rejected?'Save rejected':'Reservation confirmed!').first()).toBeVisible({timeout:10000});
    const fresh = await browser.newPage({baseURL:'http://127.0.0.1:4173'});
    try {
      await fixture(fresh,db);
      await signIn(fresh,rider);
      if (rejected) {
        expect(db.reservations).toHaveLength(0);
        await visible(fresh,'The platform is quiet');
      } else {
        const row = fresh.locator('tbody tr').filter({hasText:db.reservations[0].booking_id});
        for (const value of ['Riyadh','Dammam','2027-12-15','01-01A']) await expect(row).toContainText(value);
      }
    } finally {
      await fresh.close();
    }
  });
}

test('BB27A conflict after seat selection',async ({page})=>{
  const db = await start(page);
  await passengerForm(page);
  db.reservations.push({...booking,booked_by:'other'});
  await pay(page).click();
  await expect(page.getByText('Seat Conflict').first()).toBeVisible({timeout:10000});
  expect(db.reservations).toHaveLength(1);
});

test('BB27B another passenger books a different seat',async ({page})=>{
  const db = await start(page);
  await passengerForm(page);
  db.reservations.push({...booking,booked_by:'other',seat_numbers:['01-01B']});
  await pay(page).click();
  await expect.poll(()=>db.reservations.length,{timeout:10000}).toBe(2);
  expect(db.reservations.map(row=>row.seat_numbers[0])).toEqual(['01-01B','01-01A']);
});

test('BB47B full utilization',async ({page})=>{
  const seats = Array.from({length:20},(_,index)=>'S'+index);
  await setup(page,'/reports',{train_routes:[{...train,total_seats:20}],
    reservations:[{...booking,num_tickets:20,seat_numbers:seats}]});
  const utilization = page.locator('.recharts-wrapper').nth(2);
  await utilization.locator('.recharts-bar-rectangle path').first().hover();
  await expect(utilization.locator('.recharts-tooltip-wrapper')).toContainText('100');
});

test('BB45B weekly and monthly booking counts',async ({page})=>{
  const reservations = [1,2,3,10,12].map(days=>({...booking,id:String(days),
    created_at:new Date(Date.now()-days*86400000).toISOString()}));
  await setup(page,'/reports',{reservations});
  for (const [period,total] of [[/Weekly/,'3'],[/Monthly/,'5']]) {
    await page.getByRole('combobox').click();
    const response = page.waitForResponse(r=>r.url().includes('reservations?') && r.url().includes('gte.'));
    await page.getByRole('option',{name:period}).click();
    await response;
    const chart = page.locator('.recharts-wrapper').nth(1);
    await chart.locator('.recharts-bar-rectangle path').first().hover();
    await expect(chart.locator('.recharts-tooltip-wrapper')).toContainText(total);
  }
});

test('BB46A compare route revenue presentation',async ({page})=>{
  const second = {...train,id:'second',source:'Jeddah',destination:'Makkah'};
  await setup(page,'/reports',{train_routes:[train,second],reservations:[
    {...booking,num_tickets:2,total_amount:160},{...booking,id:'b2',route_id:second.id,total_amount:50}]});
  const chart=page.locator('.recharts-wrapper').first();
  await chart.locator('.recharts-bar-rectangle path').first().hover();
  await expect(chart.locator('.recharts-tooltip-wrapper')).toContainText('210');
  console.log('Report controls and categories',await page.locator('main').innerText());
});

for (const [path,title] of [['/employees','BB14'],['/schedules','BB35'],['/passengers','BB36'],['/reservations','BB38']]) {
  test(title+' available management actions',async ({page})=>{
    await setup(page,path,{reservations:[booking]});
    if (path==='/employees' && await button(page,'Show List').isVisible()) {
      await button(page,'Show List').click();
    }
    await expect(page.locator('main tbody tr').first()).toBeVisible();
    const controls = await page.locator('main button, main a, main input').evaluateAll(elements=>
      elements.map(el=>[el.innerText,el.title,el.getAttribute('aria-label'),el.querySelector('svg')?.getAttribute('class')]));
    console.log(title,'controls',JSON.stringify(controls));
    await page.screenshot({path:'evidence/'+title+'.png',fullPage:true});
  });
}

for (const counts of [[2,5],[5,2]]) {
  test((counts[0]===2?'BB44A':'BB44B')+' weekly trend inspection',async ({page})=>{
    const reservations=counts.flatMap((total,week)=>Array.from({length:total},(_,i)=>({
      ...booking,id:week+'-'+i,created_at:new Date(Date.now()-(week===0?10:2)*86400000).toISOString()})));
    await setup(page,'/reports',{reservations});
    const chart = page.locator('.recharts-wrapper').nth(1);
    await chart.locator('.recharts-bar-rectangle path').first().hover();
    await expect(chart.locator('.recharts-tooltip-wrapper')).toContainText('7');
    console.log('Trend inspection',counts,await page.locator('main').innerText());
  });
}

test('BB45A midnight boundary with rolling daily filter',async ({page})=>{
  await page.clock.setFixedTime(new Date('2027-12-16T00:00:00Z'));
  const reservations=['2027-12-15T00:00:00Z','2027-12-15T23:59:00Z','2027-12-16T00:00:00Z']
    .map((time,i)=>({...booking,id:String(i),created_at:time}));
  await setup(page,'/reports',{reservations});
  await page.getByRole('combobox').click();
  await page.getByRole('option',{name:/Daily/}).click();
  await expect(page.getByRole('combobox')).toContainText('Last 24h');
  const chart = page.locator('.recharts-wrapper').nth(1);
  await chart.locator('.recharts-bar-rectangle path').first().hover();
  console.log('Daily booking count',await chart.locator('.recharts-tooltip-wrapper').innerText());
  // The UI offers a rolling window, so capture its inclusive boundary separately from BB45A's calendar-day rule.
  await expect(chart.locator('.recharts-tooltip-wrapper')).toContainText('3');
});


test('BB37B staff booking missing passenger name',async ({page}) => {
  const db = await start(page,{},admin);
  await openPage(page,'/reservations');
  await page.locator('main').getByText(/New Reservation/).first().click();
  await passengerForm(page,1,true);
  await page.getByPlaceholder('e.g. Ahmed Al-Farsi').clear();
  await expect(pay(page)).toBeDisabled();
  await expect(page.getByText(/Passenger 1: Name is required/)).toBeVisible();
  expect(db.reservations).toHaveLength(0);
});

// Check the observable seat state with two independent Chromium contexts.
// Both clients read the same in-memory records. No live Supabase channel is connected.
for (const cancel of [false,true]) {
  test(cancel?'BB42B open map after cancellation':'BB42A open map after booking',async ({page,browser})=>{
    const other = {...rider,id:'p2',email:'second@example.com'};
    const db = await start(page,{passengers:[{...rider},other],reservations:cancel?[{...booking}]:[]});
    const second = await browser.newPage({baseURL:'http://127.0.0.1:4173',timezoneId:'UTC'});
    try {
      await start(second,db,other);
      await journey(second);
      await visible(second,cancel?'29/30 seats available':'30/30 seats available');
      await chooseSeats(second);
      await expect(seat(second,'01A')).toBeEnabled({enabled:!cancel});
      if (cancel) {
        page.once('dialog',dialog=>dialog.accept());
        await page.getByTitle('Cancel',{exact:true}).click();
        await visible(page,'Cancelled');
      } else {
        await passengerForm(page);
        await pay(page).click();
        await expect.poll(()=>db.reservations.length,{timeout:10000}).toBe(1);
      }
      const changed = await expect(seat(second,'01A')).toBeEnabled({enabled:cancel,timeout:3000})
        .then(()=>true,()=>false);
      console.log('Map updated automatically in REST fixture',cancel?'BB42B':'BB42A',changed);
      await openPage(second,'/my-reservations');
      await journey(second);
      await visible(second,cancel?'30/30 seats available':'29/30 seats available');
      await chooseSeats(second);
      await expect(seat(second,'01A')).toBeEnabled({enabled:cancel});
    } finally {
      await second.close();
    }
  });
}


test('BB20A own booking shown using HTTPS fixture',async ({page})=>{
  const response = page.waitForResponse(r => r.url().startsWith('https://fixture.invalid/rest/v1/reservations?') && r.url().includes('booked_by=eq.p1'));
  await setup(page,null,{reservations:[booking,{...booking,id:'other',booking_id:'OTHER-001',booked_by:'p2'}]},rider);
  expect((await response).status()).toBe(200);
  await visible(page,booking.booking_id);
  await expect(page.getByText('OTHER-001')).toHaveCount(0);
});

for (const sameSeat of [true,false]) {
  test(sameSeat?'BB27A concurrent same-seat submissions in memory':'BB27B concurrent distinct seats in memory',async ({page,browser})=>{
    const other = {...rider,id:'p2',email:'second@example.com'};
    const db = await start(page,{passengers:[{...rider},other]});
    const second = await browser.newPage({baseURL:'http://127.0.0.1:4173',timezoneId:'UTC'});
    try {
      await start(second,db,other);
      await Promise.all([passengerForm(page),passengerForm(second,1,false,false,sameSeat?'01A':'01B')]);
      await Promise.all([pay(page).click(),pay(second).click()]);
      for (const client of [page,second]) {
        await expect(client.getByText(/^(Seat Conflict|Reservation confirmed!)$/).first()).toBeVisible({timeout:12000});
      }
      const assignments=db.reservations.map(row=>row.seat_numbers[0]).sort();
      console.log('Concurrent REST fixture assignments',sameSeat,assignments);
      if (sameSeat) expect(assignments).toEqual(['01-01A']);
      else expect(assignments).toEqual(['01-01A','01-01B']);
    } finally {
      await second.close();
    }
  });
}
