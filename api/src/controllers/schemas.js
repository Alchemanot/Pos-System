// JSON schemas shared by the routes. Fastify checks every request against them before the handler runs.
export const id = { type: 'integer', minimum: 1 }; // any table id
export const idParam = { type: 'object', required: ['id'], properties: { id } }; // /things/:id
export const pin = { type: 'string', pattern: '^[0-9]{4}$' }; // 4-digit PIN
export const approver = { type: 'object', additionalProperties: false, required: ['staff_id', 'pin'], properties: { staff_id: id, pin } }; // manager PIN on this device

// An object body with exactly these properties.
export const body = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required }); // strict object
