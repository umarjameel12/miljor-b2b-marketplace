'use strict';
const express = require('express');
const router = express.Router();
const publicSupplierController = require('../../controllers/publicSupplierController');

router.get('/', (req, res) => publicSupplierController.listSuppliers(req, res));
router.get('/:id', (req, res) => publicSupplierController.getSupplierProfile(req, res));

module.exports = router;
