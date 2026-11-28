const express = require('express');
const router = express.Router();
const {
  getProfile,
  updateProfile,
  getAllUsers,
  getUserById,
  updateUserStatus,
  assignOperator,
} = require('./users.controller');
const { protect, restrictTo } = require('../../middleware/auth');

/**
 * @swagger
 * tags:
 *   name: Users
 *   description: User profiles and administrative user management
 */

// Current user profile routes
router.use(protect);

router.get('/profile', getProfile);
router.patch('/profile', updateProfile);

// Admin-only user management routes
router.use(restrictTo('admin'));

router.get('/', getAllUsers);
router.get('/:id', getUserById);
router.patch('/:id/status', updateUserStatus);

/**
 * @swagger
 * /users/{id}/operator:
 *   patch:
 *     summary: Assign an existing user to an active operator (Admin only)
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [operatorId]
 *             properties:
 *               operatorId:
 *                 type: string
 *     responses:
 *       200:
 *         description: Operator access assigned
 *       400:
 *         description: Invalid IDs or unsupported target role
 *       403:
 *         description: Administrator access required
 *       404:
 *         description: User or active operator not found
 */
router.patch('/:id/operator', assignOperator);

module.exports = router;
