import crypto from 'node:crypto';
import {tokenHash} from './booking-lifecycle.mjs';
const bad = (status,error) => Object.assign(new Error(error),{status});
export function validateBooking(input){
 const screening=Number(input.screening_id),seat=Number(input.seat_id);
 const name=typeof input.full_name==='string'?input.full_name.trim():'',email=typeof input.email==='string'?input.email.trim().toLowerCase():'';
 if(!Number.isInteger(screening)||screening<1||screening>2147483647||!Number.isInteger(seat)||seat<1||seat>2147483647)throw bad(400,'Выберите сеанс и место.');
 if(name.length<2||name.length>100||/[\u0000-\u001f]/.test(name))throw bad(400,'Укажите имя от 2 до 100 символов.');
 if(email.length>120||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||/[\u0000-\u001f]/.test(email))throw bad(400,'Проверьте email.');
 return {screening,seat,name,email};
}
export async function createBooking(pool,input){
 const value=validateBooking(input),db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query("SET LOCAL lock_timeout = '5s'");
  await db.query('SELECT pg_advisory_xact_lock($1::integer,$2::integer)',[value.screening,value.seat]);
  const available=await db.query('SELECT sc.screening_id,sc.hall_id,sc.ticket_price,s.seat_id,s.row_number,s.seat_number FROM screenings sc JOIN seats s ON s.hall_id=sc.hall_id WHERE sc.screening_id=$1 AND s.seat_id=$2 FOR SHARE OF sc,s',[value.screening,value.seat]);
  if(!available.rowCount)throw bad(404,'Место не найдено в этом зале.');
  const existing=await db.query("SELECT ticket_id FROM tickets WHERE screening_id=$1 AND seat_id=$2 AND status='active'",[value.screening,value.seat]);
  if(existing.rowCount)throw bad(409,'Это место уже занято. Выберите другое.');
  const seat=available.rows[0];
  let customer=await db.query('INSERT INTO customers (full_name,email) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING RETURNING customer_id',[value.name,value.email]);
  if(!customer.rowCount)customer=await db.query('SELECT customer_id FROM customers WHERE email=$1',[value.email]);
  const booking=await db.query("INSERT INTO bookings (customer_id,status) VALUES ($1,'pending') RETURNING booking_id,status",[customer.rows[0].customer_id]);
  const ticket=await db.query("INSERT INTO tickets (booking_id,screening_id,seat_id,hall_id,price,status) VALUES ($1,$2,$3,$4,$5,'active') RETURNING ticket_id,price",[booking.rows[0].booking_id,value.screening,value.seat,seat.hall_id,seat.ticket_price]);
  // Read back the stored link before committing; a partial reservation is never saved.
  const stored=await db.query('SELECT b.booking_id,b.status,t.ticket_id,t.price,s.row_number,s.seat_number FROM bookings b JOIN tickets t ON t.booking_id=b.booking_id JOIN seats s ON s.seat_id=t.seat_id WHERE b.booking_id=$1 AND t.ticket_id=$2',[booking.rows[0].booking_id,ticket.rows[0].ticket_id]);
  if(stored.rowCount!==1)throw Error('Booking verification failed');
  const accessToken=crypto.randomBytes(32).toString('base64url');const hold=await db.query("INSERT INTO public.rakurs_booking_holds (booking_id,expires_at,token_hash) VALUES ($1,NOW()+INTERVAL '15 minutes',$2) RETURNING expires_at,NOW() AS server_now",[booking.rows[0].booking_id,tokenHash(accessToken)]);
  await db.query('COMMIT');return {...stored.rows[0],expires_at:hold.rows[0].expires_at,server_now:hold.rows[0].server_now,access_token:accessToken};
 }catch(e){await db.query('ROLLBACK').catch(()=>{});if(e.code==='23505')throw bad(409,'Это место уже занято. Выберите другое.');if(e.code==='55P03'||e.code==='57014')throw bad(409,'Место сейчас проверяется. Попробуйте ещё раз.');throw e}
 finally{db.release()}
}
export const requests=new Map();
