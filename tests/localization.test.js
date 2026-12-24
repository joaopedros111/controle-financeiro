import test from "node:test";
import {readFile} from "node:fs/promises";
import assert from "node:assert/strict";
import { formatarMoeda, IDIOMAS, MOEDAS, textoTraduzido } from "../localization.js";
import { normalizarPreferenciasMenu } from "../preferences.js";
import { criarArmazenamento } from "../storage.js";

test("formatador suporta os idiomas e moedas disponíveis sem conversão de valor", () => {
    assert.deepEqual(IDIOMAS, ["pt-BR", "en", "es", "fr", "de", "ja"]);
    assert.deepEqual(MOEDAS, ["BRL", "USD", "EUR", "JPY"]);
    assert.equal(formatarMoeda(1234.56, "BRL", "pt-BR"), "R$ 1.234,56");
    assert.equal(formatarMoeda(1234.56, "USD", "en"), "$1,234.56");
    assert.equal(formatarMoeda(1234.56, "EUR", "de"), "1.234,56 €");
    assert.equal(formatarMoeda(1234.56, "JPY", "ja"), "￥1,235");
    assert.equal(formatarMoeda(1234.56, "BRL", "pt-BR"), formatarMoeda(1234.56, "BRL", "pt-BR"));
});

test('idioma e moeda persistem e valores não suportados usam o padrão', () => {
    { // Cenário: idioma e moeda persistem sem alterar outras preferências antigas
    const dados = new Map();
    const local = {
        getItem: (chave) => dados.get(chave) ?? null,
        setItem: (chave, valor) => dados.set(chave, String(valor)),
        removeItem: (chave) => dados.delete(chave)
    };
    const storage = criarArmazenamento(local);
    const chave = "controleFinanceiro:preferencias-menu";
    const antes = normalizarPreferenciasMenu({
        idioma: "ja",
        moeda: "JPY",
        ocultarAoIniciar: true,
        densidade: "compacta",
        tema: "pangolim"
    });
    assert.equal(storage.escreverJson(chave, antes), true);
    const depois = normalizarPreferenciasMenu(storage.lerJson(chave));
    assert.equal(depois.idioma, "ja");
    assert.equal(depois.moeda, "JPY");
    assert.equal(depois.ocultarAoIniciar, true);
    assert.equal(depois.densidade, 25);
    assert.equal(depois.tema, "pangolim");
    }
    { // Cenário: preferências antigas e valores não suportados usam idioma e moeda padrão
    assert.equal(normalizarPreferenciasMenu({}).idioma, "pt-BR");
    assert.equal(normalizarPreferenciasMenu({}).moeda, "BRL");
    const antigas = normalizarPreferenciasMenu({ idioma: "xx", moeda: "XYZ", mostrarGraficos: false });
    assert.equal(antigas.idioma, "pt-BR");
    assert.equal(antigas.moeda, "BRL");
    assert.equal(antigas.mostrarGraficos, false);
    }
});

test('catalog has complete unambiguous translations and matching parameters for all six languages',async()=>{
 const source=await readFile(new URL('../localization.js',import.meta.url),'utf8');
 const start=source.indexOf('const FRASES =')+14,end=source.indexOf('\n];',start)+2;
 const rows=Function('return '+source.slice(start,end))(),keys=new Set();
 for(const row of rows){
  assert.equal(row.length,IDIOMAS.length,row[0]);assert.equal(keys.has(row[0]),false,'Duplicate source: '+row[0]);keys.add(row[0]);
  const parameters=[...row[0].matchAll(/[{][0-9]+[}]/g)].map(m=>m[0]).sort();
  for(const [index,language] of IDIOMAS.entries()){
   assert.equal(typeof row[index],'string');assert.ok(row[index].trim(),row[0]+' '+language);
   assert.deepEqual([...row[index].matchAll(/[{][0-9]+[}]/g)].map(m=>m[0]).sort(),parameters,row[0]+' '+language);
   assert.equal(textoTraduzido(row[0],language),row[index],row[0]+' '+language);
  }
 }
});
test('complete templates preserve names, amounts and replacement characters without partial substitutions',()=>{
 for(const language of IDIOMAS){
  const name='Despesas Janeiro Salvar Moto Serasa $&';
  assert.ok(textoTraduzido('Editar entrada '+name,language).includes(name));
  assert.equal(textoTraduzido('Minha categoria Despesas Janeiro',language),'Minha categoria Despesas Janeiro');
  assert.equal(textoTraduzido('X',language),'X');
  assert.equal(textoTraduzido('Transferência para Salvar Janeiro',language),'Transferência para Salvar Janeiro');
 }
});
