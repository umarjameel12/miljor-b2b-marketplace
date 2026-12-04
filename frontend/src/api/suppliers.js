import apiClient from './client';

export const suppliersApi = {
  listPublicSuppliers: async (params = {}) => {
    const res = await apiClient.get('/suppliers', { params });
    return res.data?.data || { suppliers: [] };
  },

  getPublicSupplierProfile: async (supplierId) => {
    const res = await apiClient.get(`/suppliers/${supplierId}`);
    return res.data?.data || null;
  },
};

export default suppliersApi;
