import type { createClient } from 'redis';
import { ROOM_TTL_SECONDS, type RoomRecordV2, type Mutation } from './roomV2';

// Single-key optimistic CAS. Unlike WATCH on a shared connection, this works with
// concurrent requests on one process and with multiple Socket.IO servers.
const CAS = "if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET',KEYS[1],ARGV[2],'KEEPTTL') return 1";
const LIMIT = "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end return n";
export interface RoomV2Store {
  create(record: RoomRecordV2): Promise<boolean>;
  read(roomId: string): Promise<RoomRecordV2 | null>;
  mutate<T>(roomId: string, transition: (record: RoomRecordV2) => Mutation<T>): Promise<Mutation<T> | null>;
  limit(key: string, max: number, seconds: number): Promise<boolean>;
}
type Redis = Pick<ReturnType<typeof createClient>, 'get' | 'set' | 'eval' | 'isReady'>;
export class RedisRoomV2Store implements RoomV2Store {
  constructor(private readonly client: Redis, private readonly prefix = 'syncwatch:room-v2:') {}
  private key(roomId: string) { return this.prefix + 'room:' + roomId; }
  private check() { if (!this.client.isReady) throw new Error('Room v2 storage unavailable'); }
  async create(record: RoomRecordV2) {
    this.check();
    const ttl = Math.min(ROOM_TTL_SECONDS, Math.ceil((record.expiresAtMs - Date.now()) / 1000));
    if (ttl <= 0) return false;
    return await this.client.set(this.key(record.snapshot.roomId), JSON.stringify(record), {NX: true, EX: ttl}) === 'OK';
  }
  async read(roomId: string) {
    this.check();
    const raw = await this.client.get(this.key(roomId));
    return this.decode(raw);
  }
  private decode(raw: string | null): RoomRecordV2 | null {
    if (raw === null) return null;
    const record = JSON.parse(raw) as RoomRecordV2;
    if (record.snapshot.protocolVersion !== 2) throw new Error('Incompatible room record');
    return record.expiresAtMs > Date.now() ? record : null;
  }
  async mutate<T>(roomId: string, transition: (record: RoomRecordV2) => Mutation<T>): Promise<Mutation<T> | null> {
    const key = this.key(roomId);
    for (let attempt = 0; attempt < 16; attempt++) {
      this.check();
      const raw = await this.client.get(key);
      const record = this.decode(raw);
      if (!record || raw === null) return null;
      const mutation = transition(record);
      if (!mutation.next) return mutation;
      if (await this.client.eval(CAS, {keys: [key], arguments: [raw, JSON.stringify(mutation.next)]}) === 1) return mutation;
      // Yield on contention; never acknowledge an uncommitted transition.
      await new Promise(resolve => setTimeout(resolve, Math.min(20, attempt * 2)));
    }
    throw new Error('Room v2 transaction contention');
  }
  async limit(key: string, max: number, seconds: number) {
    this.check();
    return Number(await this.client.eval(LIMIT, {keys: [this.prefix + 'limit:' + key], arguments: [String(seconds)]})) <= max;
  }
}
