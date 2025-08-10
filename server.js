// backend/server.js

const express = require('express');
const cors = require('cors');
const crypto = require('crypto'); // Para gerar UUIDs
const path = require('path');

// Usando 'better-sqlite3' para uma API síncrona e mais simples
const Database = require('better-sqlite3');
const { clear } = require('console');

// --- CONFIGURAÇÃO INICIAL ---
const app = express();
const PORT = 3001;

// Middlewares
app.use(cors());
app.use(express.json());

// --- BANCO DE DADOS ---
// Aponta para um arquivo 'estoque.db' na mesma pasta do server.js
const db = new Database(path.resolve(__dirname, 'estoque.db'), { fileMustExist: false });

// Habilita o WAL mode para melhor performance e concorrência
db.pragma('journal_mode = WAL');

// Função para criar as tabelas se não existirem
function setupDatabase() {
  const createProdutosTable = `
    CREATE TABLE IF NOT EXISTS produtos (
      id TEXT PRIMARY KEY,
      sku TEXT UNIQUE NOT NULL,
      nome TEXT NOT NULL,
      descricao TEXT,
      categoria TEXT,
      unidade TEXT NOT NULL,
      quantidade INTEGER NOT NULL DEFAULT 0,
      estoqueMinimo INTEGER,
      localArmazenamento TEXT,
      fornecedor TEXT,
      criadoEm TEXT NOT NULL,
      atualizadoEm TEXT
    );
  `;

  const createMovsTable = `
    CREATE TABLE IF NOT EXISTS movimentacoes (
      id TEXT PRIMARY KEY,
      produtoId TEXT NOT NULL,
      tipo TEXT NOT NULL,
      quantidade INTEGER NOT NULL,
      motivo TEXT,
      criadoEm TEXT NOT NULL,
      FOREIGN KEY (produtoId) REFERENCES produtos (id) ON DELETE CASCADE
    );
  `;

  // Executa a criação das tabelas
  db.exec(createProdutosTable);
  db.exec(createMovsTable);
  console.log("Banco de dados SQLite conectado e tabelas verificadas.");
}

// Roda a configuração inicial do banco de dados
setupDatabase();


// --- FUNÇÕES HELPER ---
function uid() {
  return crypto.randomUUID();
}

function gerarSKU() {
  const skuPart = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `PROD-${skuPart}`;
}

function nowISO() {
  return new Date().toISOString();
}


// --- ROTAS DA API ---

// GET: Listar todos os produtos
app.get('/api/produtos', (req, res) => {
  try {
    const stmt = db.prepare('SELECT * FROM produtos ORDER BY nome ASC');
    const produtos = stmt.all();
    res.json(produtos);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET: Listar todas as movimentações
app.get('/api/movimentacoes', (req, res) => {
    try {
      const stmt = db.prepare('SELECT * FROM movimentacoes ORDER BY criadoEm DESC');
      const movs = stmt.all();
      res.json(movs);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
});

// POST: Criar um novo produto
app.post('/api/produtos', (req, res) => {
  try {
    // Pega os dados do corpo da requisição
    const { nome, descricao, categoria, unidade, quantidade, estoqueMinimo, localArmazenamento, fornecedor } = req.body;
    
    // Validação básica
    if (!nome || !unidade) {
        return res.status(400).json({ error: 'Nome e Unidade são obrigatórios.' });
    }

    // Cria o objeto do novo produto, com ID e SKU gerados pelo backend
    const novoProduto = {
      id: uid(),
      sku: gerarSKU(),
      nome,
      descricao,
      categoria,
      unidade,
      quantidade: Number(quantidade) || 0,
      estoqueMinimo: Number(estoqueMinimo) || null,
      localArmazenamento,
      fornecedor,
      criadoEm: nowISO(),
      atualizadoEm: null,
    };

    const stmt = db.prepare(
        'INSERT INTO produtos (id, sku, nome, descricao, categoria, unidade, quantidade, estoqueMinimo, localArmazenamento, fornecedor, criadoEm, atualizadoEm) VALUES (@id, @sku, @nome, @descricao, @categoria, @unidade, @quantidade, @estoqueMinimo, @localArmazenamento, @fornecedor, @criadoEm, @atualizadoEm)'
    );
    
    stmt.run(novoProduto);

    // Retorna o objeto completo do produto criado, como o frontend espera
    res.status(201).json(novoProduto);
  } catch (err) {
    // Trata erros, como SKU duplicado
    res.status(500).json({ error: err.message });
  }
});

// PUT: Atualizar um produto existente
app.put('/api/produtos/:id', (req, res) => {
    try {
        const { id } = req.params;
        const patch = req.body;
        
        // Constrói a query de atualização dinamicamente
        const fields = Object.keys(patch).map(field => `${field} = ?`).join(', ');
        const values = Object.values(patch);
        
        const stmt = db.prepare(`UPDATE produtos SET ${fields}, atualizadoEm = ? WHERE id = ?`);
        const info = stmt.run(...values, nowISO(), id);

        if (info.changes === 0) {
            return res.status(404).json({ error: 'Produto não encontrado.' });
        }
        res.status(200).json({ message: 'Produto atualizado com sucesso.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// DELETE: Deletar um produto
app.delete('/api/produtos/:id', (req, res) => {
    try {
        const { id } = req.params;
        // A foreign key com "ON DELETE CASCADE" removerá as movimentações associadas automaticamente.
        const stmt = db.prepare('DELETE FROM produtos WHERE id = ?');
        const info = stmt.run(id);

        if (info.changes === 0) {
            return res.status(404).json({ error: 'Produto não encontrado.' });
        }
        res.status(200).json({ message: 'Produto e suas movimentações foram excluídos.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST: Criar uma movimentação (com transação para segurança)
app.post('/api/movimentacoes', (req, res) => {
    const { produtoId, tipo, quantidade, motivo } = req.body;

    if (!produtoId || !tipo || !quantidade || quantidade <= 0) {
        return res.status(400).json({ error: 'Dados da movimentação inválidos.' });
    }

    // A transação garante que ambas as operações (update e insert) funcionem, ou nenhuma delas.
    const transacao = db.transaction(() => {
        const produto = db.prepare('SELECT quantidade FROM produtos WHERE id = ?').get(produtoId);
        if (!produto) {
            throw new Error('Produto não encontrado para movimentação.');
        }

        let novaQuantidade;
        if (tipo === "ajuste") {
            novaQuantidade = Number(quantidade);
        } else {
            const delta = tipo === "entrada" ? Number(quantidade) : -Number(quantidade);
            novaQuantidade = produto.quantidade + delta;
        }
        novaQuantidade = Math.max(0, novaQuantidade);

        db.prepare('UPDATE produtos SET quantidade = ?, atualizadoEm = ? WHERE id = ?')
          .run(novaQuantidade, nowISO(), produtoId);

        const novaMov = {
            id: uid(),
            produtoId,
            tipo,
            quantidade: Number(quantidade),
            motivo,
            criadoEm: nowISO()
        };
        db.prepare('INSERT INTO movimentacoes (id, produtoId, tipo, quantidade, motivo, criadoEm) VALUES (@id, @produtoId, @tipo, @quantidade, @motivo, @criadoEm)')
          .run(novaMov);
        
        return novaMov;
    });

    try {
        const resultado = transacao();
        res.status(201).json(resultado);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// --- INICIA O SERVIDOR ---
app.listen(PORT, () => {
  console.log(`🚀 Servidor backend rodando em http://localhost:${PORT}`);
});