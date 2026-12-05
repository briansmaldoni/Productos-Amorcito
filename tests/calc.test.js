const test = require('node:test');
const assert = require('node:assert/strict');
const Calc = require('../calc.js');

test('parseNum maneja formatos es-AR y evita errores 1000x en decimales', () => {
  assert.equal(Calc.parseNum('70.300', 'money'), 70300);
  assert.equal(Calc.parseNum('$1.250,50', 'money'), 1250.5);
  assert.equal(Calc.parseNum('15,5', 'qty'), 15.5);
  assert.equal(Calc.parseNum('0.500', 'qty'), 0.5);
  assert.equal(Calc.parseNum('1.5', 'qty'), 1.5);
  assert.equal(Calc.parseNum('0.25', 'qty'), 0.25);
  assert.equal(Calc.hasAmbiguousQtyDot('1.500'), true);
  assert.equal(Calc.hasAmbiguousQtyDot('0.500'), false);
});

test('Caso real 1: gasto total de lote $70.300, 24 unidades, venta $8.000', () => {
  const m = Calc.computeProductMetrics({
    nombre: 'Producto 1',
    cantidadLote: 24,
    precioVenta: 8000,
    paquetesEnteros: true,
    insumos: [
      { nombre: 'Insumos totales', modo: 'lote', precioCompra: 70300 }
    ]
  });

  assert.equal(m.valid, true);
  assert.equal(m.inversionTotal, 70300);
  assert.ok(Math.abs(m.costoUnitario - (70300 / 24)) < 0.01);
  assert.equal(m.beUnidades, 9);
  assert.equal(m.desdeProducto, 10);
  assert.equal(m.gananciaNetaLote, 24 * 8000 - 70300);
});

test('Caso real 2: Hoja $1.000 + Algodon $8.000/500g usando 30g, lote 16 u.', () => {
  const baseProd = {
    nombre: 'Producto con algodón',
    cantidadLote: 16,
    precioVenta: 3000,
    paquetesEnteros: true,
    insumos: [
      { nombre: 'Hoja', modo: 'unidad', precioCompra: 1000, usaCantidad: 1 },
      { nombre: 'Algodón', modo: 'paquete', precioCompra: 8000, traeCantidad: 500, unidadMedida: 'g', usaCantidad: 30 }
    ]
  };

  const m3000 = Calc.computeProductMetrics(baseProd);
  assert.equal(m3000.costoUnitario, 1480);
  assert.equal(m3000.limitingYield, 16);
  assert.equal(m3000.inversionTotal, 16000 + 8000); // 16 hojas + 1 paquete algodon
  assert.equal(m3000.beUnidades, 8);
  assert.equal(m3000.desdeProducto, 9);

  const m3500 = Calc.computeProductMetrics(Object.assign({}, baseProd, { precioVenta: 3500 }));
  assert.equal(m3500.beUnidades, 7);
  assert.equal(m3500.desdeProducto, 8);
});

test('ceilSafe evita error IEEE-754 y agrupa filas del mismo paquete', () => {
  assert.equal(Calc.ceilSafe((0.1 * 7) / 0.7), 1);

  const m = Calc.computeProductMetrics({
    nombre: 'Caja bipartita',
    cantidadLote: 1,
    precioVenta: 10000,
    paquetesEnteros: true,
    insumos: [
      { nombre: 'Cartulina rosa', modo: 'paquete', precioCompra: 5000, traeCantidad: 10, unidadMedida: 'u', usaCantidad: 4 },
      { nombre: 'Cartulina rosa', modo: 'paquete', precioCompra: 5000, traeCantidad: 10, unidadMedida: 'u', usaCantidad: 4 }
    ]
  });

  // 8 de 10 hojas en total -> debe contar 1 paquete ($5.000), no 2 ($10.000)
  assert.equal(m.costoUnitario, 4000);
  assert.equal(m.inversionTotal, 5000);
});

test('deriveInsumoCatalog separa Algodon de Algodon verde y ordena por rev reciente', () => {
  const catalog = Calc.deriveInsumoCatalog([
    {
      id: 'p1',
      rev: 1,
      deleted: false,
      nombre: 'Prod viejo',
      insumos: [
        { nombre: 'Algodón', modo: 'paquete', precioCompra: 6000, traeCantidad: 500, unidadMedida: 'g', usaCantidad: 30 }
      ]
    },
    {
      id: 'p2',
      rev: 3,
      deleted: false,
      nombre: 'Prod nuevo',
      insumos: [
        { nombre: '  algodón  ', modo: 'paquete', precioCompra: 8000, traeCantidad: 500, unidadMedida: 'g', usaCantidad: 25 },
        { nombre: 'Algodón verde', modo: 'paquete', precioCompra: 9500, traeCantidad: 500, unidadMedida: 'g', usaCantidad: 20 }
      ]
    }
  ]);

  assert.equal(catalog.length, 2);
  const alg = catalog.find((c) => c.key === 'algodón');
  const algVerde = catalog.find((c) => c.key === 'algodón verde');
  assert.ok(alg);
  assert.ok(algVerde);
  assert.equal(alg.precioCompra, 8000);
  assert.equal(algVerde.precioCompra, 9500);
});

test('findCascadeAffectedProducts detecta cambios de costo sin confundir modos distintos', () => {
  const saved = [
    {
      id: 'a',
      deleted: false,
      nombre: 'Velas',
      insumos: [
        { nombre: 'Algodón', modo: 'paquete', precioCompra: 8000, traeCantidad: 500, unidadMedida: 'g', usaCantidad: 30 }
      ]
    },
    {
      id: 'b',
      deleted: false,
      nombre: 'Otro modo',
      insumos: [
        { nombre: 'Algodón', modo: 'unidad', precioCompra: 500, usaCantidad: 1 }
      ]
    }
  ];

  const draft = {
    id: 'c',
    nombre: 'Nuevo',
    insumos: [
      { nombre: 'Algodón', modo: 'paquete', precioCompra: 9200, traeCantidad: 500, unidadMedida: 'g', usaCantidad: 40 }
    ]
  };

  const res = Calc.findCascadeAffectedProducts(saved, draft);
  assert.deepEqual(res.affectedProductIds, ['a']);
  assert.deepEqual(res.affectedProductNames, ['Velas']);
  assert.equal(res.changes[0].precioCompra, 9200);
});

test('Caso real Bolitas de Navidad: $47.300 + 12 impresiones ($1.500) + $5.000 cintas = $70.300', () => {
  const m = Calc.computeProductMetrics({
    nombre: 'Bolitas de Navidad',
    cantidadLote: 24,
    precioVenta: 8000,
    paquetesEnteros: true,
    insumos: [
      { nombre: 'Bolitas', modo: 'paquete', precioCompra: 47300, traeCantidad: 24, unidadMedida: 'u', usaCantidad: 1 },
      { nombre: 'Impresiones', modo: 'lote', precioCompra: 1500, usaCantidad: 12 },
      { nombre: 'Cintas', modo: 'lote', precioCompra: 5000, usaCantidad: 1 }
    ]
  });

  assert.equal(m.valid, true);
  assert.equal(m.inversionTotal, 70300);
  assert.ok(Math.abs(m.costoUnitario - 2929.17) < 0.01);
  assert.equal(m.beUnidades, 9);
  assert.equal(m.desdeProducto, 10);
  assert.equal(m.gananciaNetaLote, 121700);
});

test('formatMoneyInput formatea miles es-AR y conserva posicion del cursor', () => {
  assert.deepEqual(Calc.formatMoneyInput('47300', 5), { value: '47.300', cursor: 6 });
  // Insertar un digito en el medio ("487.300" con cursor despues del "8")
  assert.deepEqual(Calc.formatMoneyInput('487.300', 2), { value: '487.300', cursor: 2 });
  // Editar "47.300" cambiando 7->8 (input "48300" con cursor en 2 -> "48.300" con cursor en 2)
  assert.deepEqual(Calc.formatMoneyInput('48300', 2), { value: '48.300', cursor: 2 });
  // Centavos con coma
  assert.deepEqual(Calc.formatMoneyInput('1250,5', 6), { value: '1.250,5', cursor: 7 });
  assert.deepEqual(Calc.formatMoneyInput('', 0), { value: '', cursor: 0 });
});

test('parseNum acota valores superiores a 1e12 para evitar Infinity/NaN', () => {
  assert.equal(Calc.parseNum(1e12, 'money'), 1e12);
  assert.equal(Calc.parseNum(1e13, 'money'), 0);
  assert.equal(Calc.parseNum('99999999999999', 'qty'), 0);
});

test('deriveInsumoCatalog y findCascadeAffectedProducts soportan claves reservadas de Object.prototype', () => {
  const products = [
    {
      id: 'p1',
      rev: 2,
      deleted: false,
      nombre: 'Prod prototipo',
      insumos: [
        { nombre: 'constructor', modo: 'unidad', precioCompra: 100, usaCantidad: 1 },
        { nombre: '__proto__', modo: 'unidad', precioCompra: 200, usaCantidad: 1 },
        { nombre: 'toString', modo: 'unidad', precioCompra: 300, usaCantidad: 1 }
      ]
    }
  ];

  const catalog = Calc.deriveInsumoCatalog(products);
  assert.equal(catalog.length, 3);
  assert.ok(catalog.find((c) => c.key === 'constructor'));
  assert.ok(catalog.find((c) => c.key === '__proto__'));
  assert.ok(catalog.find((c) => c.key === 'tostring'));

  const cascade = Calc.findCascadeAffectedProducts(products, {
    id: 'p2',
    nombre: 'Otro',
    insumos: [{ nombre: 'constructor', modo: 'unidad', precioCompra: 150, usaCantidad: 1 }]
  });
  assert.deepEqual(cascade.affectedProductIds, ['p1']);
});



