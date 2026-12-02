import React, { useState, useEffect } from 'react';
import { db } from '../firebase/firebase.jsx';
import { Modal, Box, Button, TextField, MenuItem, Select, FormControl, InputLabel, Switch, FormControlLabel } from '@mui/material';
import './addFunctionModal.css';
import { t } from '../../utils/i18n';
import { ACTION, OPERATORS, AQI_LEVELS, isRuleAction } from '../../utils/sceneRules';

const AddFunctionModal = ({ open, handleClose, functionData }) => {
    const [devices, setDevices] = useState([]);
    const [name, setName] = useState(functionData?.name || '');
    const [device, setDevice] = useState(functionData?.deviceId || '');
    const [action, setAction] = useState(functionData?.action || '');
    const [operator, setOperator] = useState(functionData?.operator || OPERATORS.GTE);
    const [threshold, setThreshold] = useState(functionData?.threshold || 3);
    const [webhookUrl, setWebhookUrl] = useState(functionData?.webhookUrl || '');
    const [message, setMessage] = useState(functionData?.message || '');
    const [isEnabled, setIsEnabled] = useState(functionData?.state || false);

    useEffect(() => {
        const fetchDevices = () => {
            const currentUserUid = localStorage.getItem('uid');

            return db.collection('devices')
                .where('uids', 'array-contains', currentUserUid)
                .onSnapshot(snapshot => {
                    const devicesData = snapshot.docs.map(doc => {
                        const data = doc.data();
                        const userData = data.usersData.find(user => user.uid === currentUserUid);
                        return {
                            id: doc.id,
                            ...data,
                            name: userData ? userData.name : null // Adiciona o nome apenas se o userData for encontrado
                        };
                    }).filter(device => device.name !== null); // Filtra dispositivos onde o nome não é nulo

                    setDevices(devicesData);
                });
        };

        const unsubscribe = fetchDevices();

        return () => {
            unsubscribe();
        };
    }, []);

    const handleSave = () => {
        const newFunction = {
            name,
            device,
            action,
            webhookUrl: action === ACTION.WEBHOOK ? webhookUrl : '',
            message: action === ACTION.WEBHOOK ? '' : message.trim(),
            operator: isRuleAction(action) ? operator : '',
            threshold: isRuleAction(action) ? Number(threshold) : null,
            state: isEnabled
        };

        if (functionData?.id) {
            db.collection('functions').doc(functionData.id).update(newFunction).then(() => {
                handleClose();
            });
        } else {
            db.collection('functions').add(newFunction).then(() => {
                handleClose();
            });
        }
    };

    const handleDelete = () => {
        if (functionData?.id) {
            db.collection('functions').doc(functionData.id).delete().then(() => {
                handleClose();
            });
        }
    };

    return (
        <Modal
            open={open}
            onClose={handleClose}
        >
            <Box className="modalBox">
                <h2 className="modalHeader">{functionData ? t('editFunction') : t('addNewFunction')}</h2>
                <TextField
                    label={t('labelName')}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    fullWidth
                    margin="normal"
                />
                <FormControl fullWidth margin="normal">
                    <InputLabel>{t('labelDevice')}</InputLabel>
                    <Select
                        value={device}
                        onChange={(e) => setDevice(e.target.value)}
                    >
                        {devices.map(dev => (
                            <MenuItem key={dev.id} value={dev.id}>{dev.name}</MenuItem>
                        ))}
                    </Select>
                </FormControl>

                <FormControl fullWidth margin="normal">
                    <InputLabel>{t('labelAction')}</InputLabel>
                    <Select
                        value={action}
                        onChange={(e) => setAction(e.target.value)}
                    >
                        <MenuItem value={ACTION.WEBHOOK}>{t('actionWebhook')}</MenuItem>
                        <MenuItem value={ACTION.NOTIFICATION}>{t('actionNotification')}</MenuItem>
                        <MenuItem value={ACTION.ALERT}>{t('actionAlert')}</MenuItem>
                    </Select>
                </FormControl>
                {isRuleAction(action) && (
                    <Box className="conditionRow">
                        <FormControl margin="normal" fullWidth className="conditionOperator">
                            <InputLabel>{t('labelCondition')}</InputLabel>
                            <Select value={operator} onChange={(e) => setOperator(e.target.value)}>
                                <MenuItem value={OPERATORS.GTE}>{t('conditionGte')}</MenuItem>
                                <MenuItem value={OPERATORS.LTE}>{t('conditionLte')}</MenuItem>
                            </Select>
                        </FormControl>
                        <FormControl margin="normal" className="conditionThreshold">
                            <InputLabel>{t('labelAqiLevel')}</InputLabel>
                            <Select value={threshold} onChange={(e) => setThreshold(e.target.value)}>
                                {AQI_LEVELS.map(lvl => (
                                    <MenuItem key={lvl} value={lvl}>{lvl}</MenuItem>
                                ))}
                            </Select>
                        </FormControl>
                    </Box>
                )}
                {action === ACTION.WEBHOOK && (
                    <TextField
                        label={t('labelWebhookUrl')}
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        fullWidth
                        margin="normal"
                    />
                )}
                {isRuleAction(action) && action !== ACTION.WEBHOOK && (
                    <TextField
                        label={t('labelMessage')}
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        fullWidth
                        margin="normal"
                    />
                )}
                <FormControl fullWidth margin="normal">
                    <FormControlLabel
                        control={
                            <Switch
                                checked={isEnabled}
                                onChange={(e) => setIsEnabled(e.target.checked)}
                                color="primary"
                            />
                        }
                        label={isEnabled ? t('deviceOn') : t('deviceOff')}
                    />
                </FormControl>
                <Box className="modalActions">
                    <Button onClick={handleClose}>{t('cancel')}</Button>
                    {functionData && <Button variant="contained" color="secondary" onClick={handleDelete}>{t('delete')}</Button>}
                    <Button variant="contained" color="primary" onClick={handleSave}>{t('save')}</Button>
                </Box>
            </Box>
        </Modal>
    );
};

export default AddFunctionModal;
