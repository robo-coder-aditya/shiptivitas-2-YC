import express from 'express';
import Database from 'better-sqlite3';

const app = express();

app.use(express.json());

app.get('/', (req, res) => {
  return res.status(200).send({'message': 'SHIPTIVITY API. Read documentation to see API docs'});
});

// We are keeping one connection alive for the rest of the life application for simplicity
const db = new Database('./clients.db');

// Don't forget to close connection when server gets terminated
const closeDb = () => db.close();
process.on('SIGTERM', closeDb);
process.on('SIGINT', closeDb);

/**
 * Validate id input
 * @param {any} id
 */
const validateId = (id) => {
  if (!Number.isInteger(id) || id < 1) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Id can only be integer.',
      },
    };
  }
  const client = db.prepare('select * from clients where id = ? limit 1').get(id);
  if (!client) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Cannot find client with that id.',
      },
    };
  }
  return {
    valid: true,
  };
}

/**
 * Validate priority input
 * @param {any} priority
 */
const validatePriority = (priority) => {
  if (!Number.isInteger(priority) || priority < 1) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid priority provided.',
      'long_message': 'Priority can only be positive integer.',
      },
    };
  }
  return {
    valid: true,
  }
}

/**
 * Get all of the clients. Optional filter 'status'
 * GET /api/v1/clients?status={status} - list all clients, optional parameter status: 'backlog' | 'in-progress' | 'complete'
 */
app.get('/api/v1/clients', (req, res) => {
  const status = req.query.status;
  if (status) {
    // status can only be either 'backlog' | 'in-progress' | 'complete'
    if (status !== 'backlog' && status !== 'in-progress' && status !== 'complete') {
      return res.status(400).send({
        'message': 'Invalid status provided.',
        'long_message': 'Status can only be one of the following: [backlog | in-progress | complete].',
      });
    }
    const clients = db.prepare('select * from clients where status = ?').all(status);
    return res.status(200).send(clients);
  }
  const statement = db.prepare('select * from clients');
  const clients = statement.all();
  return res.status(200).send(clients);
});

/**
 * Get a client based on the id provided.
 * GET /api/v1/clients/{client_id} - get client by id
 */
app.get('/api/v1/clients/:id', (req, res) => {
  const id = parseInt(req.params.id , 10);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    return res.status(400).send(messageObj);
  }
  return res.status(200).send(db.prepare('select * from clients where id = ?').get(id));
});

/**
 * Update client information based on the parameters provided.
 * When status is provided, the client status will be changed
 * When priority is provided, the client priority will be changed with the rest of the clients accordingly
 * Note that priority = 1 means it has the highest priority (should be on top of the swimlane).
 * No client on the same status should not have the same priority.
 * This API should return list of clients on success
 *
 * PUT /api/v1/clients/{client_id} - change the status of a client
 *    Data:
 *      status (optional): 'backlog' | 'in-progress' | 'complete',
 *      priority (optional): integer,
 *
 */
app.put('/api/v1/clients/:id', (req, res) => {
  const id = parseInt(req.params.id , 10);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    return res.status(400).send(messageObj);
  }

  let { status, priority } = req.body;
  let clients = db.prepare('select * from clients').all();
  const client = clients.find(client => client.id === id);

  /* ---------- Update code below ----------*/
  // validating status
  if (status && status !== 'backlog' && status !== 'in-progress' && status !== 'complete') {
    return res.status(400).send({
      'message': 'Invalid status provided.',
      'long_message': 'Status can only be one of the following: [backlog | in-progress | complete].',
    });
  }

  // validating priority
  if(priority !== undefined){
    const { valid, messageObj } = validatePriority(priority);
    if (!valid) {
      return res.status(400).send(messageObj);
    }
  }
  const oldStatus = client.status;
  const oldPriority = client.priority;

  const newStatus = status ? status : oldStatus;
  let newPriority;
  const result = db.prepare("Select MAX(priority) as maxPriority from clients where status = ?").get(newStatus);
  const highestPriority = result.maxPriority;
  if(priority !== undefined){
    //priority is explicitly mentioned, hence this becomes the newPriority
    newPriority = priority
  }
  else if(oldStatus === newStatus){
    //goes to the end, but not highestPrioriy+1 because we're not adding any element, only reordering;
    newPriority = oldPriority;
  }
  else{
    //goes to the end of a new swimlane, hence adds 1 element
    newPriority = highestPriority+1;
  }

  //implementing the change by updating priority and status as required

  const updateClients = db.transaction(() => {
    // 1. Reordering in the same swimlane
    if(oldStatus === newStatus){
      if(newPriority > oldPriority){
        //moving down
        db.prepare(`Update clients
          set priority = priority-1
          where status = ?
          and priority > ?
          and priority <= ?
        `).run(oldStatus, oldPriority, newPriority);

        db.prepare(`Update clients
          set priority = ?
          where id = ?
        `).run(newPriority, id);
      }
      else if(newPriority < oldPriority){
        //moving down
        db.prepare(`Update clients
          set priority = priority+1
          where status = ?
          and priority >= ?
          and priority < ?
        `).run(oldStatus, newPriority, oldPriority);

        db.prepare(`Update clients
          set priority = ?
          where id = ?
        `).run(newPriority, id);
      }
      else{
        //no changes, do nothing
      }
    }

    // 2. Cross swimlane reordering
    else{
      //move everyone in the old lane up the order once
      db.prepare(`Update clients
        set priority = priority -1
        where status = ?
        and priority > ?
      `).run(oldStatus, oldPriority);

      //move everyone in the new lane down the order once
      db.prepare(`Update clients
        set priority = priority + 1
        where status = ?
        and priority >= ?
      `).run(newStatus, newPriority);

      //update the moved client
      db.prepare(`Update clients
        set status = ?,
        priority = ?
        where id = ?
      `).run(newStatus, newPriority, id);
    }
  })
  try{
    updateClients();
  }
  catch(err){
    console.error(err);
    return res.status(500).send("Server error");
  }
  let updatedClients = db.prepare(`Select * from clients`).all();
  return res.status(200).send(updatedClients);
});

app.listen(3001);
console.log('app running on port ', 3001);
