import test from "node:test";
import assert from "node:assert/strict";
import { functionalSettings, settingsEquivalent } from "../sync-core.js";
import { chaveLocalConta, caminhoConta, registrosFinanceiros, combinarRegistros, migrationBackup, recordsEquivalent, validateRemoteSettings, mergeRemoteSettings, reconcileRemoteConflicts, validateRemoteConflicts } from "../sync-core.js";

const income = (id, extra = {}) => ({ month: "2026-10", type: "receitas", id, record: { id, nome: "Salário", valor: 1000, ...extra } });
const state = (records = []) => ({ versao: 3, tema: "claro", categorias: [], orcamentos: { padrao: {}, meses: {} }, meses: { "2026-10": { receitas: records, despesas: [] } } });

test("settings equivalence ignores transport metadata and category/key order without mutating inputs", () => {
    const a = { version: 3, categories: ["Serasa", "Moto"], theme: "claro", budgets: { padrao: { Serasa: 200, Moto: 100 }, meses: {} }, revision: "a", updatedAt: { seconds: 1, nanoseconds: 0 } };
    const b = { version: 3, categories: ["Moto", "Serasa"], theme: "claro", budgets: { meses: {}, padrao: { Moto: 100, Serasa: 200 } }, revision: "b", updatedAt: { seconds: 9, nanoseconds: 0 } };
    const before = JSON.stringify([a, b]);
    assert.equal(settingsEquivalent(a, b), true);
    assert.equal(settingsEquivalent(a,{...a,theme:"escuro"}),true);
    assert.deepEqual(functionalSettings(a).categories, ["Moto", "Serasa"]);
    assert.equal(JSON.stringify([a, b]), before);
    assert.equal(Object.hasOwn(functionalSettings(a), "revision"), false);
});

test("settings equivalence preserves real differences, version, exact names and missing versus zero budgets", () => {
    const a = { version: 3, categories: ["Moto", "Serasa"], theme: "claro", budgets: { padrao: {}, meses: {} } };
    for (const changed of [{ ...a, version: 2 }, { ...a, categories: ["Moto"] },
        { ...a, categories: ["moto", "Serasa"] }, { ...a, categories: ["Moto ", "Serasa"] },
        { ...a, budgets: { padrao: { Moto: 0 }, meses: {} } }]) {
        assert.equal(settingsEquivalent(a, changed), false);
    }
    for (const invalid of [{ ...a, categories: ["Moto", "Moto"] }, { ...a, theme: "invalid" },
        { ...a, budgets: { padrao: { Moto: -1 }, meses: {} } }, {}, undefined]) {
        assert.equal(settingsEquivalent(invalid, invalid), false);
    }
});

test("contas têm chaves e caminhos estritamente isolados por UID", () => {
    assert.notEqual(chaveLocalConta("user-a"), chaveLocalConta("user-b"));
    assert.equal(caminhoConta("user-a", "records", "abc"), "users/user-a/records/abc");
    assert.throws(() => caminhoConta("user-a", "public", "abc"));
    assert.throws(() => chaveLocalConta("../user"));
});

test("primeira migração combina os meses e mantém IDs; repetição é idempotente", () => {
    const result = combinarRegistros([income("local")], [income("remote")]);
    assert.deepEqual(result.records.map((entry) => entry.id).sort(), ["local", "remote"]);
    const repeat = combinarRegistros(result.records, [income("remote")]);
    assert.equal(repeat.records.length, 2);
});

test("IDs idênticos com conteúdo diferente preservam ambos e registram conflito", () => {
    const result = combinarRegistros([income("same", { valor: 10 })], [income("same", { valor: 20 })]);
    assert.equal(result.conflitos.length, 1);
    assert.equal(result.records.length, 2);
});

test("IDs distintos com campos equivalentes são candidatos e não somem por padrão", () => {
    const result = combinarRegistros([income("a")], [income("b")]);
    assert.equal(result.possiveisDuplicatas.length, 1);
    assert.equal(result.records.length, 2);
    assert.equal(combinarRegistros([income("a")], [income("b")], { deduplicarExatos: true }).records.length, 1);
    assert.equal(combinarRegistros([income("a", { valor: 1 })], [income("b")]).possiveisDuplicatas.length, 0);
});

test("interrupção de migração pode ser repetida sem mudar o backup inicial ou duplicar registros", () => {
    const store = new Map(); const storage = { get: (key) => store.get(key), set: (key, value) => (store.set(key, structuredClone(value)), true) };
    const local = [income("same"), income("local")], remote = [income("same"), income("remote")];
    migrationBackup(state(local.map((entry) => entry.record)), storage, "user-a");
    const first = combinarRegistros(local, remote);
    const backupBeforeRetry = structuredClone(store.get("controleFinanceiro:sync-backup:user-a"));
    migrationBackup(state(first.records.map((entry) => entry.record)), storage, "user-a");
    const resumed = combinarRegistros(first.records, remote);
    assert.deepEqual(store.get("controleFinanceiro:sync-backup:user-a"), backupBeforeRetry);
    assert.equal(resumed.records.length, first.records.length);
});

test("recorrências de entradas e despesas mantêm os identificadores da série na combinação", () => {
    const local = [income("income-1", { serie: "serie-receita" }), { month: "2026-10", type: "despesas", id: "expense-1", record: { id: "expense-1", nome: "Parcela", valor: 100, categoria: "Casa", serie: "serie-despesa", parcela: { atual: 1, total: 3 } } }];
    const merged = combinarRegistros(local, []);
    assert.equal(merged.records[0].record.serie, "serie-receita");
    assert.equal(merged.records[1].record.serie, "serie-despesa");
    assert.equal(merged.records[1].record.parcela.total, 3);
});

test("equivalência de registros ignora ordem das chaves, mas compara todos os campos", () => {
    const remote = { id: "r1", nome: "Salário", valor: 1000, serie: "serie-a" };
    const sameData = { serie: "serie-a", valor: 1000, nome: "Salário", id: "r1" };
    const changedMetadata = { ...sameData, serie: "serie-b" };

    assert.equal(recordsEquivalent(remote, sameData), true);
    assert.equal(recordsEquivalent(remote, changedMetadata), false);
});

test("restaurar backup combina registros sem transformar ausências em exclusões da nuvem", () => {
    const restoredBackup = [income("backup")], remote = [income("cloud")];
    const merged = combinarRegistros(restoredBackup, remote);
    assert.deepEqual(new Set(merged.records.map((entry) => entry.id)), new Set(["backup", "cloud"]));
    assert.equal(merged.records.some((entry) => entry.deleted), false);
});

test("configuração remota é rejeitada inteira se qualquer categoria ou orçamento for inválido", () => {
    const valid = { version: 3, categories: ["Casa"], theme: "claro", budgets: { padrao: { Casa: 10 }, meses: {} }, revision: "rev-1", updatedAt: { seconds: 10, nanoseconds: 0 } };
    assert.equal(validateRemoteSettings(valid), true);
    assert.equal(validateRemoteSettings({ ...valid, categories: ["Casa", 12] }), false);
    assert.equal(validateRemoteSettings({ ...valid, budgets: { ...valid.budgets, padrao: { Casa: "10" } } }), false);
    assert.equal(validateRemoteSettings({ ...valid, budgets: { ...valid.budgets, meses: { "2026-10": { Casa: 20 } } } }), true);
    assert.equal(validateRemoteSettings({ ...valid, budgets: { ...valid.budgets, meses: { "2026-13": { Casa: 20 } } } }), false);
    assert.equal(validateRemoteSettings({ ...valid, budgets: { ...valid.budgets, meses: { "2026-10": { Casa: -1 } } } }), false);
    assert.equal(validateRemoteSettings({ ...valid, injected: { unsafe: true } }), false);
    const many = Array.from({ length: 14 }, (_, index) => `Categoria ${index}`);
    const manySettings = { ...valid, categories: many, budgets: { padrao: Object.fromEntries(many.map((category, index) => [category, index * 10])), meses: {} } };
    assert.equal(validateRemoteSettings(manySettings), true);
    assert.equal(validateRemoteSettings({ ...manySettings, categories: [...many, 3] }), false);
    assert.equal(validateRemoteSettings({ ...manySettings, categories: [...many, "Categoria 0"] }), false);
    assert.equal(validateRemoteSettings({ ...manySettings, budgets: { padrao: { ...manySettings.budgets.padrao, "Categoria desconhecida": 1 }, meses: {} } }), false);
    const local = { categorias: ["Local"], tema: "rosa", orcamentos: { padrao: { Local: 50 }, meses: {} } };
    const rejected = mergeRemoteSettings(local, { ...valid, categories: ["Casa", 12] });
    assert.equal(rejected.valid, false);
    assert.deepEqual(rejected.state, local);
    assert.equal(mergeRemoteSettings(local, valid).valid, true);
});

test("segundo dispositivo recupera conflitos remotos uma vez e respeita resolução remota", () => {
    const conflict = { operationId: "op-1", entityKey: "entity-1", local: { month: "2026-10", type: "receitas", id: "r1", record: { id: "r1", nome: "A", valor: 10 }, deleted: false }, remote: null, createdAt: { seconds: 10, nanoseconds: 0 }, _docId: "op-1" };
    assert.equal(validateRemoteConflicts([conflict]).length, 1);
    assert.equal(validateRemoteConflicts([{ ...conflict, createdAt: "invalid" }]), null);
    const first = reconcileRemoteConflicts([], [conflict]);
    assert.equal(first.length, 1);
    assert.equal(first[0].operationId, "op-1");
    assert.equal(reconcileRemoteConflicts(first, [conflict]).length, 1);
    assert.equal(reconcileRemoteConflicts([{ kind: "concurrent-change", operation: { id: "op-1", value: conflict.local }, remote: null }], [conflict])[0].source, "firestore");
    assert.deepEqual(reconcileRemoteConflicts(first, [{ ...conflict, resolved: true, resolution: "local", resolvedAt: { seconds: 11, nanoseconds: 0 } }]), []);
    assert.deepEqual(reconcileRemoteConflicts([], [{ ...conflict, operationId: null }]), []);
});
